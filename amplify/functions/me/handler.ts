import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2, APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { extractAuthContext } from '../../shared/auth';
import { HttpError, jsonResponse } from '../../shared/http';
import type { UserProfileRecord } from '../../shared/types';

export interface MeHandlerDeps {
  upsertAndGetProfile: (input: {
    userId: string;
    email: string;
    name: string;
  }) => Promise<UserProfileRecord | null>;
}

export function createMeHandler(deps: MeHandlerDeps): APIGatewayProxyHandlerV2 {
  return async (event: APIGatewayProxyEventV2) => {
    try {
      const auth = extractAuthContext(event);
      const profile = await deps.upsertAndGetProfile({
        userId: auth.userId,
        email: auth.email,
        name: auth.name,
      });

      return jsonResponse(200, {
        userId: auth.userId,
        email: auth.email,
        name: profile?.name || auth.name,
        groups: auth.groups,
        role: auth.role,
        consentGivenAt: profile?.consentGivenAt ?? null,
        consentVersion: profile?.consentVersion ?? null,
        enrollmentApprovalStatus: profile?.enrollmentApprovalStatus ?? 'NOT_REQUESTED',
        enrollmentRequestedAt: profile?.enrollmentRequestedAt ?? null,
        enrollmentApprovedAt: profile?.enrollmentApprovedAt ?? null,
        hasCompletedInitialEnrollment: Boolean(profile?.firstEnrolledAt || profile?.faceId),
        qrCooldownUntil: profile?.qrCooldownUntil ?? null,
        faceEnrolled: Boolean(profile?.faceId),
        enrolledAt: profile?.enrolledAt ?? null,
      });
    } catch (error) {
      if (error instanceof HttpError) {
        return jsonResponse(error.statusCode, {
          code: error.code,
          message: error.message,
          details: error.details,
        });
      }
      console.error('Unexpected error in /me:', error);
      return jsonResponse(500, {
        code: 'INTERNAL_ERROR',
        message: 'Failed to load profile.',
      });
    }
  };
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = createMeHandler({
  async upsertAndGetProfile({ userId, email, name }) {
    const tableName = process.env.USERS_TABLE_NAME;
    if (!tableName) {
      return null;
    }
    const res = await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { userId },
        UpdateExpression: 'SET email = :email, #name = :name, updatedAt = :updatedAt',
        ExpressionAttributeNames: { '#name': 'name' },
        ExpressionAttributeValues: {
          ':email': email.toLowerCase(),
          ':name': name,
          ':updatedAt': new Date().toISOString(),
        },
        ReturnValues: 'ALL_NEW',
      })
    );
    return (res.Attributes as UserProfileRecord | undefined) ?? null;
  },
});
