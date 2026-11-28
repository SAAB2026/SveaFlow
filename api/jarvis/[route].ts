import { clientIpFromHeaders, createJarvis } from '../../server/jarvis/handlers.js';

// Serverless entry for /api/jarvis/* (status, brain, tts, stt-token). Keys come from the project's
// server-side environment variables.

const jarvis = createJarvis({ env: () => process.env });

const handle = (req: Request): Promise<Response> => jarvis.handle(req, { ip: clientIpFromHeaders(req.headers), local: false });

export { handle as GET, handle as POST };
