// Prints a short-term Bedrock API key (12 hours at most, never longer than the
// signing credentials) for AWS_PROFILE. Called by bedrock-credentials.sh only.
import { getTokenProvider } from '@aws/bedrock-token-generator';

const key = await getTokenProvider({
  profile: process.env.AWS_PROFILE,
  region: process.env.AWS_REGION || 'us-west-2',
  expiresInSeconds: 43200,
})();
process.stdout.write(key);
