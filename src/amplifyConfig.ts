import { Amplify } from 'aws-amplify';

interface AmplifyOutputsShape {
  auth?: {
    aws_region?: string;
  };
  custom?: {
    apiUrl?: string;
    region?: string;
  };
}

const outputModules = import.meta.glob('../amplify_outputs.json', {
  eager: true,
}) as Record<string, { default?: AmplifyOutputsShape } | AmplifyOutputsShape>;

const rawEntry = Object.values(outputModules)[0];
const resolvedOutputs: AmplifyOutputsShape | null =
  rawEntry && 'default' in rawEntry && rawEntry.default
    ? rawEntry.default
    : (rawEntry as AmplifyOutputsShape | undefined) ?? null;

export const isAmplifyConfigured = Boolean(resolvedOutputs?.auth);

if (resolvedOutputs && isAmplifyConfigured) {
  Amplify.configure(resolvedOutputs as Parameters<typeof Amplify.configure>[0]);
}

export function getApiUrl(): string {
  const url = resolvedOutputs?.custom?.apiUrl;
  if (!url) {
    throw new Error('Backend API URL is missing from amplify_outputs.json.');
  }
  return url.replace(/\/$/, '');
}

export function getAwsRegion(): string {
  return resolvedOutputs?.custom?.region || resolvedOutputs?.auth?.aws_region || 'ap-southeast-2';
}
