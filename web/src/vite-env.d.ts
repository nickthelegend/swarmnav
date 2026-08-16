/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Override the provenance API origin, e.g. when it runs on another host. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
