import { kratosAdminVite } from '@maxal_studio/kratosjs/vite';

// No `vite` import: `kratosjs build-admin` and the dev server load this file with
// KratosJs's own vite, so the app needs no vite for its admin client.
export default kratosAdminVite();
