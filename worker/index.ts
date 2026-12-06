// The entry module may only export handlers: the Workers runtime refuses to start if it exports anything else.
import { handle, type Env } from './api';

export default { fetch: (req: Request, env: Env): Promise<Response> => handle(req, env) };
