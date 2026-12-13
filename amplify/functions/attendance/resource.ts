import { defineFunction } from '@aws-amplify/backend';

export const attendanceFn = defineFunction({
  name: 'gatepass-attendance',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 25,
});
