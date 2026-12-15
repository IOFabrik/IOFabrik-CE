/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Supabase project URL, e.g. https://xyz.supabase.co */
  readonly VITE_SUPABASE_URL: string;
  /** Supabase publishable (public) key — replaces the legacy anon key */
  readonly VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY: string;
  /** App version injected at build time */
  readonly VITE_APP_VERSION?: string;
  /** Enable offline review fixtures in this build. */
  readonly VITE_REVIEW_FIXTURES?: '1';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
