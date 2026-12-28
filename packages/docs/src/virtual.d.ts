declare module "virtual:docs-theme" {
  export const site: string;
  export const title: string;
  export const description: string;
  export const nav: import("./nav.ts").Nav;
  export const llms: { intro?: string } | undefined;
  export const languages: readonly string[];
  export const version: string | undefined;
  export const footer: import("./options.ts").Footer | undefined;
  export const stats: import("./repo-stats.ts").RepoStats | undefined;
  export const previewImage: import("./text.ts").Text | undefined;
  export const structuredData: Readonly<Record<string, object>> | undefined;
  export const docsPage: false | string | undefined;
  export const lastmod: boolean;
  export const movedAnchors: import("./moved.ts").MovedAnchors | undefined;
}

declare module "virtual:docs-theme/pictures" {
  /** Adresse auf der Website (/screenshots/mail.png) → Bild */
  export const pictures: ReadonlyMap<string, ImageMetadata>;
}
