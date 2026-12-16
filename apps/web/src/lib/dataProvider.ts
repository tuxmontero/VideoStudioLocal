import type {
  BaseRecord,
  CreateParams,
  CustomParams,
  DataProvider,
  DeleteOneParams,
  GetListParams,
  GetListResponse,
  GetOneParams,
  UpdateParams,
} from '@refinedev/core';

/**
 * dataProvider REST contra Fastify (/api/...).
 * Refine usa TanStack Query v5 por debajo: no hay otra capa de fetching.
 * Los endpoints de recursos se implementan en F1/F2; el contrato ya queda fijado:
 *   GET    /api/<resource>?page=1&pageSize=20&sort=field&order=asc&<filtros>
 *   GET    /api/<resource>/<id>
 *   POST   /api/<resource>
 *   PATCH  /api/<resource>/<id>
 *   DELETE /api/<resource>/<id>
 * Respuesta de lista: { data, total, page, pageSize }
 */
const API_URL = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      message = body.error ?? body.message ?? message;
    } catch {
      // respuesta sin cuerpo JSON
    }
    throw new Error(message);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function buildQuery(params: GetListParams): string {
  const search = new URLSearchParams();
  // Refine v5 usa `currentPage`; se mantiene `page` como nombre del parámetro REST.
  search.set('page', String(params.pagination?.currentPage ?? 1));
  search.set('pageSize', String(params.pagination?.pageSize ?? 20));

  const sorter = params.sorters?.[0];
  if (sorter) {
    search.set('sort', sorter.field);
    search.set('order', sorter.order);
  }

  for (const filter of params.filters ?? []) {
    // Un filtro condicional (and/or) no tiene `field`: se ignora en el contrato REST plano.
    if ('field' in filter && filter.value !== undefined && filter.value !== null) {
      search.set(filter.field, String(filter.value));
    }
  }

  return search.toString();
}

export const dataProvider: DataProvider = {
  getApiUrl: () => API_URL,

  async getList<TData extends BaseRecord = BaseRecord>(
    params: GetListParams,
  ): Promise<GetListResponse<TData>> {
    const query = buildQuery(params);
    // Refine espera su propio sobre; el backend devuelve uno compatible.
    return request<GetListResponse<TData>>(`/${params.resource}?${query}`);
  },

  async getOne<TData extends BaseRecord = BaseRecord>({ resource, id }: GetOneParams) {
    const data = await request<TData>(`/${resource}/${encodeURIComponent(String(id))}`);
    return { data };
  },

  async create<TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    variables,
  }: CreateParams<TVariables>) {
    const data = await request<TData>(`/${resource}`, {
      method: 'POST',
      body: JSON.stringify(variables),
    });
    return { data };
  },

  async update<TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    id,
    variables,
  }: UpdateParams<TVariables>) {
    const data = await request<TData>(`/${resource}/${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      body: JSON.stringify(variables),
    });
    return { data };
  },

  async deleteOne<TData extends BaseRecord = BaseRecord, TVariables = {}>({
    resource,
    id,
  }: DeleteOneParams<TVariables>) {
    const data = await request<TData>(`/${resource}/${encodeURIComponent(String(id))}`, {
      method: 'DELETE',
    });
    return { data };
  },

  async custom<TData extends BaseRecord = BaseRecord, TQuery = unknown, TPayload = unknown>({
    url,
    method,
    payload,
    query,
  }: CustomParams<TQuery, TPayload>) {
    const search = query
      ? `?${new URLSearchParams(query as Record<string, string>).toString()}`
      : '';
    const data = await request<TData>(`${url}${search}`, {
      method: method.toUpperCase(),
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    return { data };
  },
};