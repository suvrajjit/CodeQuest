import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RADIUS_METERS,
  haversineDistanceMeters,
  validateCheckInLocation,
} from '../amplify/shared/geo';

describe('Step 3: Location and 50m radius checks', () => {
  const centerLat = -33.8688;
  const centerLng = 151.2093;

  it('defaults radius to 50 meters', () => {
    expect(DEFAULT_RADIUS_METERS).toBe(50);
  });

  it('passes when student is within 50m and GPS accuracy is acceptable', () => {
    // ~22 meters north of center
    const res = validateCheckInLocation({
      demoMode: false,
      centerLat,
      centerLng,
      radiusMeters: 50,
      maxGpsAccuracyMeters: 50,
      studentLat: centerLat + 0.0002,
      studentLng: centerLng,
      accuracyMeters: 15,
    });
    expect(res.passed).toBe(true);
    expect(res.skippedDemoMode).toBe(false);
    expect(res.distanceMeters).toBeLessThan(50);
  });

  it('rejects readings with poor GPS accuracy', () => {
    const res = validateCheckInLocation({
      demoMode: false,
      centerLat,
      centerLng,
      radiusMeters: 50,
      maxGpsAccuracyMeters: 50,
      studentLat: centerLat,
      studentLng: centerLng,
      accuracyMeters: 180,
    });
    expect(res.passed).toBe(false);
    expect(res.code).toBe('GPS_ACCURACY_TOO_POOR');
    expect(res.reason).toContain('too poor');
  });

  it('rejects readings outside 50m radius', () => {
    // ~111 meters north of center
    const dist = haversineDistanceMeters(centerLat, centerLng, centerLat + 0.001, centerLng);
    expect(dist).toBeGreaterThan(100);

    const res = validateCheckInLocation({
      demoMode: false,
      centerLat,
      centerLng,
      radiusMeters: 50,
      maxGpsAccuracyMeters: 50,
      studentLat: centerLat + 0.001,
      studentLng: centerLng,
      accuracyMeters: 10,
    });
    expect(res.passed).toBe(false);
    expect(res.code).toBe('OUTSIDE_RADIUS');
    expect(res.reason).toContain('50 m');
  });

  it('skips location check ONLY when teacher enabled Demo Mode', () => {
    const res = validateCheckInLocation({
      demoMode: true,
      centerLat,
      centerLng,
      radiusMeters: 50,
      maxGpsAccuracyMeters: 50,
      studentLat: undefined,
      studentLng: undefined,
      accuracyMeters: undefined,
    });
    expect(res.passed).toBe(true);
    expect(res.skippedDemoMode).toBe(true);
    expect(res.distanceMeters).toBeNull();
  });
});
