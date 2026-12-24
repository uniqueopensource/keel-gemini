// Explicit root supplied by the local installer/user only; no discovery or fallback.
import {isAbsolute} from 'node:path';
const root=process.env.KEEL_PROJECT_ROOT;
if(typeof root !== 'string' || !isAbsolute(root) || process.argv.length!==2) {
  process.stderr.write('Set KEEL_PROJECT_ROOT to an absolute trusted Keel project directory.\n');
  process.exit(2);
}
process.argv.splice(2,0,'--root',root);
await import('./mcp.mjs');
