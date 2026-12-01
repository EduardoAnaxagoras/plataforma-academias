export class ApiError extends Error {
  status: number;
  code: string;
  data: any;
  constructor(status: number, code: string, message: string, data?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
      // toda mutação vai como JSON (o servidor recusa outro formato: defesa contra CSRF)
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, 'sem_conexao', 'Sem conexão com o servidor. Verifique a internet e tente de novo.');
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if ([502, 503, 504].includes(res.status) && !data?.code) {
      throw new ApiError(0, 'sem_conexao', 'O servidor não respondeu. Tente de novo em instantes.');
    }
    throw new ApiError(res.status, data?.code ?? 'erro', data?.message ?? `Erro ${res.status}`, data);
  }
  return data as T;
}

export const api = {
  get: <T = any>(url: string, params?: Record<string, string | number | undefined | null>) => {
    if (params) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      const s = qs.toString();
      if (s) url += (url.includes('?') ? '&' : '?') + s;
    }
    return request<T>('GET', url);
  },
  post: <T = any>(url: string, body?: unknown) => request<T>('POST', url, body),
  put: <T = any>(url: string, body?: unknown) => request<T>('PUT', url, body),
  patch: <T = any>(url: string, body?: unknown) => request<T>('PATCH', url, body),
  del: <T = any>(url: string) => request<T>('DELETE', url, {}),
};

/** Chave de idempotência por ação: o mesmo clique repetido nunca gera dois pagamentos. */
export const idemKey = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
