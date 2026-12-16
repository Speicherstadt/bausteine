/** All timestamps are Unix milliseconds. Hashes are SHA-256 in lowercase hex. */
export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  scopes: string[];
  method: "none" | "client_secret_basic" | "client_secret_post";
  secretHash: string | null;
  refresh: boolean;
  createdAt: number;
}

/** One consent, identified by its code digest throughout all rotations. */
export interface OAuthGrant {
  codeHash: string;
  clientId: string;
  subject: string;
  resource: string;
  scopes: string[];
  redirectUri: string;
  challenge: string;
  codeExpiresAt: number;
  /** Absent only before the first exchange. Keep the grant while the connection lives. */
  tokens?: {
    accessHash: string;
    accessExpiresAt: number;
    refreshHash: string | null;
    expiresAt: number;
  };
}

export interface OAuthTransaction {
  client(id: string): Promise<OAuthClient | undefined>;
  addClient(client: OAuthClient): Promise<void>;
  /** IDs without a connection, oldest first, with a stable tie breaker. */
  unusedClients(): Promise<readonly string[]>;
  removeClient(id: string): Promise<void>;
  /** Hide revoked or disabled grants and subjects no longer eligible for these scopes. */
  grant(codeHash: string): Promise<OAuthGrant | undefined>;
  /** Replace the current access hash and index each new refresh hash, keeping all previous ones. */
  saveGrant(grant: OAuthGrant): Promise<void>;
  codeForRefresh(refreshHash: string): Promise<string | undefined>;
  /** Disable the grant for both access and refresh. Record the event in the same transaction. */
  revoke(codeHash: string, reason: "invalid_exchange" | "code_reuse" | "refresh_reuse"): Promise<void>;
}

/** Serialize conflicting calls across all instances, including eviction. Commit on any return, roll back on throw. */
export type OAuthStore = <T>(work: (tx: OAuthTransaction) => Promise<T>) => Promise<T>;
