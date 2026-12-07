// Client serveur du portail, commun aux applications du groupe (côté serveur seulement) :
// appel de l'API du portail avec le cookie de session reçu, délai maximal, et cache court de l'identité par session.
// Chaque application garde ses types (PortalMe…) et sa recopie locale ; seule la mécanique est ici.

export type PortalResult<T> = { ok: true; data: T } | { ok: false; status: 401 | 403 };

/** Le portail n'a pas répondu à temps, ou a répondu autre chose que 2xx / 401 / 403. */
export class PortalUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PortalUnavailableError";
  }
}

/** Délai maximal d'un appel au portail : au-delà, la page échoue au lieu d'attendre la limite de la fonction. */
export const PORTAL_TIMEOUT_MS = 3_000;

/** Appel serveur à l'API du portail (`GET baseUrl + path`) avec le cookie de la requête en cours. */
export async function fetchPortal<T>(
  baseUrl: string,
  path: string,
  cookie: string | null | undefined,
  { timeoutMs = PORTAL_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<PortalResult<T>> {
  if (!cookie) return { ok: false, status: 401 };
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
      headers: { cookie },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new PortalUnavailableError(`Portail injoignable sur ${path}`, { cause: error });
  }
  if (response.status === 401 || response.status === 403) return { ok: false, status: response.status };
  if (!response.ok) throw new PortalUnavailableError(`Portail indisponible (${response.status} sur ${path})`);
  return { ok: true, data: (await response.json()) as T };
}

export type SessionCacheOptions<V> = {
  /** Durée de vie d'une réponse gardée. Un retrait d'accès s'applique donc au plus ttlMs plus tard. */
  ttlMs?: number;
  /** Nombre d'entrées au-delà duquel les plus anciennes sont retirées. */
  max?: number;
  /** Faut-il garder ce résultat ? Par défaut tout ; un échec (promesse rejetée) n'est jamais gardé. */
  keep?: (value: V) => boolean;
};

/**
 * Cache par instance, par clé de session (le jeton du cookie du portail) : les pages, actions et images d'une même
 * personne ne repaient pas un aller-retour au portail pendant ttlMs ; des appels simultanés n'en font qu'un.
 * Sans clé, rien n'est gardé.
 */
export function createSessionCache<V>({ ttlMs = 60_000, max = 500, keep = () => true }: SessionCacheOptions<V> = {}) {
  const entries = new Map<string, { expires: number; value: Promise<V> }>();
  // Horloge monotone : Next.js (cacheComponents) refuse Date.now() pendant le pré-rendu d'une page.
  const clock = () => performance.now();

  return function cached(key: string | null | undefined, load: () => Promise<V>): Promise<V> {
    if (!key) return load();
    const now = clock();
    const hit = entries.get(key);
    if (hit && hit.expires > now) return hit.value;

    const value = load();
    entries.set(key, { expires: now + ttlMs, value });
    const forget = () => {
      if (entries.get(key)?.value === value) entries.delete(key);
    };
    value.then((result) => {
      if (!keep(result)) forget();
    }, forget);
    if (entries.size > max) {
      for (const [entryKey, entry] of entries) if (entry.expires <= now || entries.size > max) entries.delete(entryKey);
    }
    return value;
  };
}
