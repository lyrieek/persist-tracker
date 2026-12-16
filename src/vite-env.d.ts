/// <reference types="vite/client" />

declare const __STATIC_MODE__: boolean;

interface ImportMetaEnv {
  readonly VITE_STATIC?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
