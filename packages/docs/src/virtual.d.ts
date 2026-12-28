declare module "virtual:docs-theme" {
  export const site: string;
  export const languages: readonly string[];
  export const version: string | undefined;
  export const footer: import("./options.ts").Footer | undefined;
  export const stats: import("./repo-stats.ts").RepoStats | undefined;
  export const previewImage: import("./text.ts").Text | undefined;
  export const structuredData: Readonly<Record<string, object>> | undefined;
}

declare module "virtual:docs-theme/pictures" {
  /** Adresse auf der Website (/screenshots/mail.png) → Bild */
  export const pictures: ReadonlyMap<string, ImageMetadata>;
}
