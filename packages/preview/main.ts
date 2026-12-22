import { loadPreviewConfig } from './load-preview-config.ts';
import { startPreviewService } from './start-preview-service.ts';

const config = await loadPreviewConfig(process.env, (path) => Bun.file(path).text());

const service = startPreviewService(config);
const terminated = Promise.withResolvers<undefined>();

process.once('SIGTERM', () => {
  terminated.resolve(undefined);
});

await terminated.promise;

// a stop that fails prints its error and exits 1
await service.stop();

process.exit(0);
