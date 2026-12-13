export const DEFAULT_RADIUS_METERS = 50;
export const DEFAULT_MAX_GPS_ACCURACY_METERS = 50;

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function isValidCoordinates(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Computes great-circle distance in meters using the Haversine formula.
 */
export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c * 100) / 100;
}

export interface LocationValidationResult {
  passed: boolean;
  skippedDemoMode: boolean;
  distanceMeters: number | null;
  accuracyMeters: number | null;
  code?: 'LOCATION_MISSING' | 'GPS_ACCURACY_TOO_POOR' | 'OUTSIDE_RADIUS';
  reason: string;
}

export function validateCheckInLocation(params: {
  demoMode: boolean;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  maxGpsAccuracyMeters: number;
  studentLat?: unknown;
  studentLng?: unknown;
  accuracyMeters?: unknown;
}): LocationValidationResult {
  const {
    demoMode,
    centerLat,
    centerLng,
    radiusMeters,
    maxGpsAccuracyMeters,
    studentLat,
    studentLng,
    accuracyMeters,
  } = params;

  if (demoMode) {
    return {
      passed: true,
      skippedDemoMode: true,
      distanceMeters: null,
      accuracyMeters: typeof accuracyMeters === 'number' ? accuracyMeters : null,
      reason: 'Location check skipped because Teacher Demo Mode is enabled for this session.',
    };
  }

  if (
    !isValidCoordinates(studentLat, studentLng) ||
    typeof accuracyMeters !== 'number' ||
    !Number.isFinite(accuracyMeters) ||
    accuracyMeters < 0
  ) {
    return {
      passed: false,
      skippedDemoMode: false,
      distanceMeters: null,
      accuracyMeters: null,
      code: 'LOCATION_MISSING',
      reason: 'Valid GPS latitude, longitude, and accuracy reading are required.',
    };
  }

  if (accuracyMeters > maxGpsAccuracyMeters) {
    return {
      passed: false,
      skippedDemoMode: false,
      distanceMeters: null,
      accuracyMeters,
      code: 'GPS_ACCURACY_TOO_POOR',
      reason: `GPS accuracy (±${Math.round(accuracyMeters)} m) is too poor; must be ≤ ${maxGpsAccuracyMeters} m.`,
    };
  }

  const distanceMeters = haversineDistanceMeters(
    centerLat,
    centerLng,
    studentLat as number,
    studentLng as number
  );

  if (distanceMeters > radiusMeters) {
    return {
      passed: false,
      skippedDemoMode: false,
      distanceMeters,
      accuracyMeters,
      code: 'OUTSIDE_RADIUS',
      reason: `You are ${Math.round(distanceMeters)} m away from the session centre (limit ${radiusMeters} m).`,
    };
  }

  return {
    passed: true,
    skippedDemoMode: false,
    distanceMeters,
    accuracyMeters,
    reason: `Within ${radiusMeters} m radius (${Math.round(distanceMeters)} m away, GPS ±${Math.round(accuracyMeters)} m).`,
  };
}
