import type { OAuthClient, OAuthGrant, OAuthTransaction, OAuthStore } from "../oauth.ts";

/** One serializable test database, including the index of spent refresh tokens. */
export function memoryStore() {
  let data = {
    clients: new Map<string, OAuthClient>(),
    grants: new Map<string, OAuthGrant>(),
    refresh: new Map<string, string>(),
    revoked: new Map<string, string>(),
  };
  let tail = Promise.resolve();
  const transaction: OAuthStore = (work) => {
    const run = tail.then(async () => {
      const next = structuredClone(data);
      const { clients, grants, refresh, revoked } = next;
      const tx: OAuthTransaction = {
        client: async (id) => clients.get(id),
        addClient: async (client) => {
          clients.set(client.id, client);
        },
        unusedClients: async () => {
          const used = new Set([...grants.values()].filter((g) => g.tokens).map((g) => g.clientId));
          return [...clients.keys()].filter((id) => !used.has(id));
        },
        removeClient: async (id) => {
          clients.delete(id);
        },
        grant: async (id) => (revoked.has(id) ? undefined : grants.get(id)),
        saveGrant: async (grant) => {
          grants.set(grant.codeHash, grant);
          if (grant.tokens?.refreshHash) refresh.set(grant.tokens.refreshHash, grant.codeHash);
        },
        codeForRefresh: async (hash) => refresh.get(hash),
        revoke: async (id, reason) => {
          revoked.set(id, reason);
        },
      };
      const result = await work(tx);
      data = next;
      return result;
    });
    tail = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  return { transaction, read: () => data };
}
