// Demo scripts only make sense against the demo deployment (myprotocol.eth in demo/instance).
import { resolve } from 'node:path';
import { INSTANCE_DIR } from '../src/lib/config.ts';

export function assertDemoInstance() {
  if (resolve(INSTANCE_DIR) !== resolve(import.meta.dirname, 'instance')) {
    console.error(`demo scripts need NAMEVAULT_DIR=demo/instance (current instance: ${INSTANCE_DIR})`);
    process.exit(1);
  }
}
