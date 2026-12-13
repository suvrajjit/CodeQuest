import {
  CreateCollectionCommand,
  DeleteFacesCommand,
  DescribeCollectionCommand,
  DetectFacesCommand,
  IndexFacesCommand,
  RekognitionClient,
  SearchFacesByImageCommand,
} from '@aws-sdk/client-rekognition';
import type { LivenessChallengeType } from './types';

export interface LivenessVerificationResult {
  passed: boolean;
  confidence: number | null;
  referenceImageBytes: Uint8Array | null;
  reason: string;
}

export interface FaceMatchResult {
  matched: boolean;
  similarity: number | null;
  reason: string;
}

export interface RekognitionService {
  ensureCollection(collectionId: string): Promise<void>;
  verifyDetectFacesChallenge(
    challenge: LivenessChallengeType,
    imageBytes: Uint8Array,
    minConfidence: number
  ): Promise<LivenessVerificationResult>;
  indexFace(collectionId: string, userId: string, imageBytes: Uint8Array): Promise<string>;
  searchMatchingFace(
    collectionId: string,
    expectedFaceId: string,
    imageBytes: Uint8Array,
    threshold: number
  ): Promise<FaceMatchResult>;
  deleteFace(collectionId: string, faceId: string): Promise<void>;
}

const MIN_IMAGE_BYTES = 500;
const MAX_IMAGE_BYTES = 4_500_000;

export function decodeBase64Image(imageBase64: string): Uint8Array {
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    throw new Error('Camera image is required.');
  }
  const stripped = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  if (!stripped || !/^[A-Za-z0-9+/=]+$/.test(stripped)) {
    throw new Error('Camera image payload is not valid base64.');
  }
  const buf = Buffer.from(stripped, 'base64');
  if (buf.byteLength < MIN_IMAGE_BYTES || buf.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Camera image size is out of allowed range (500 B – 4.5 MB).');
  }
  return new Uint8Array(buf);
}

export function getChallengePrompt(challenge: LivenessChallengeType): string {
  return challenge === 'SMILE'
    ? 'Smile clearly at the camera with both eyes open'
    : 'Look straight at the camera with both eyes open';
}

export function createRekognitionService(client = new RekognitionClient({})): RekognitionService {
  return {
    async ensureCollection(collectionId: string): Promise<void> {
      try {
        await client.send(new DescribeCollectionCommand({ CollectionId: collectionId }));
      } catch (error) {
        if ((error as { name?: string }).name === 'ResourceNotFoundException') {
          await client.send(new CreateCollectionCommand({ CollectionId: collectionId }));
          return;
        }
        throw error;
      }
    },

    async verifyDetectFacesChallenge(
      challenge: LivenessChallengeType,
      imageBytes: Uint8Array,
      minConfidence: number
    ): Promise<LivenessVerificationResult> {
      const res = await client.send(
        new DetectFacesCommand({
          Image: { Bytes: imageBytes },
          Attributes: ['ALL'],
        })
      );

      const faces = res.FaceDetails ?? [];
      if (faces.length === 0) {
        return {
          passed: false,
          confidence: null,
          referenceImageBytes: null,
          reason: 'No face detected in the camera frame. Center your face in good lighting.',
        };
      }
      if (faces.length > 1) {
        return {
          passed: false,
          confidence: null,
          referenceImageBytes: null,
          reason: `Detected ${faces.length} faces in the frame. Only one person may be visible.`,
        };
      }

      const face = faces[0];
      const confidence =
        typeof face.Confidence === 'number' ? Math.round(face.Confidence * 100) / 100 : null;

      if (face.Sunglasses?.Value === true && (face.Sunglasses.Confidence ?? 0) >= 70) {
        return {
          passed: false,
          confidence,
          referenceImageBytes: null,
          reason: 'Please remove sunglasses before verifying.',
        };
      }

      if (face.FaceOccluded?.Value === true && (face.FaceOccluded.Confidence ?? 0) >= 75) {
        return {
          passed: false,
          confidence,
          referenceImageBytes: null,
          reason: 'Your face appears partially covered. Remove any obstruction and retry.',
        };
      }

      if (face.EyesOpen?.Value === false && (face.EyesOpen.Confidence ?? 0) >= 70) {
        return {
          passed: false,
          confidence,
          referenceImageBytes: null,
          reason: 'Eyes must be clearly open for verification.',
        };
      }

      if (confidence === null || confidence < minConfidence) {
        return {
          passed: false,
          confidence,
          referenceImageBytes: null,
          reason: `Face detection confidence (${confidence ?? 0}%) is below the ${minConfidence}% threshold.`,
        };
      }

      const yaw = Math.abs(face.Pose?.Yaw ?? 0);
      const pitch = Math.abs(face.Pose?.Pitch ?? 0);
      if (yaw > 25 || pitch > 25) {
        return {
          passed: false,
          confidence,
          referenceImageBytes: null,
          reason: 'Face the camera more directly (head angle too steep).',
        };
      }

      if (challenge === 'SMILE') {
        const isSmiling = face.Smile?.Value === true && (face.Smile?.Confidence ?? 0) >= 55;
        if (!isSmiling) {
          return {
            passed: false,
            confidence,
            referenceImageBytes: null,
            reason: 'Challenge check failed: please smile clearly at the camera and try again.',
          };
        }
      }

      return {
        passed: true,
        confidence,
        referenceImageBytes: imageBytes,
        reason: `Live challenge (${challenge}) & face quality verified (${confidence}% >= ${minConfidence}%).`,
      };
    },

    async indexFace(collectionId: string, userId: string, imageBytes: Uint8Array): Promise<string> {
      const res = await client.send(
        new IndexFacesCommand({
          CollectionId: collectionId,
          Image: { Bytes: imageBytes },
          ExternalImageId: userId,
          MaxFaces: 1,
          QualityFilter: 'AUTO',
        })
      );

      const faceId = res.FaceRecords?.[0]?.Face?.FaceId;
      if (!faceId) {
        const reasons =
          res.UnindexedFaces?.flatMap((u) => u.Reasons ?? []).join(', ') || 'No clear face detected';
        throw new Error(`Could not index face: ${reasons}.`);
      }
      return faceId;
    },

    async searchMatchingFace(
      collectionId: string,
      expectedFaceId: string,
      imageBytes: Uint8Array,
      threshold: number
    ): Promise<FaceMatchResult> {
      const res = await client.send(
        new SearchFacesByImageCommand({
          CollectionId: collectionId,
          Image: { Bytes: imageBytes },
          FaceMatchThreshold: threshold,
          MaxFaces: 5,
        })
      );

      const matches = res.FaceMatches ?? [];
      const exactMatch = matches.find((m) => m.Face?.FaceId === expectedFaceId);
      if (!exactMatch) {
        return {
          matched: false,
          similarity: null,
          reason: `Face did not match the enrolled student profile at ${threshold}% similarity threshold.`,
        };
      }

      const similarity =
        typeof exactMatch.Similarity === 'number'
          ? Math.round(exactMatch.Similarity * 100) / 100
          : threshold;

      return {
        matched: true,
        similarity,
        reason: `Face matched enrolled profile (${similarity}% similarity).`,
      };
    },

    async deleteFace(collectionId: string, faceId: string): Promise<void> {
      await client.send(
        new DeleteFacesCommand({
          CollectionId: collectionId,
          FaceIds: [faceId],
        })
      );
    },
  };
}
