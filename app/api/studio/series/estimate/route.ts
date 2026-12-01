import { handleStudioSeriesFoodSize } from './handler';

export const runtime = 'nodejs';
export const maxDuration = 55;

export async function POST(request: Request) {
  return handleStudioSeriesFoodSize(request);
}
