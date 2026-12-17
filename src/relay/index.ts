/** The audio relay. It runs on its own thread (relayWorker.ts, started by RelayHost), which must never load the UI toolkit. */
export { RelayHost } from './relayHost';
export type { SentVideo } from './relayProtocol';
export type { ShareHost } from './shareHost';
