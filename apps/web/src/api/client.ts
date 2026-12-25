import type {
  CreateGraphInput,
  GraphSnapshot,
  GraphSummary,
  ImportGraphInput,
} from '@connections/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore json parse error
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export const apiClient = {
  async listGraphs(): Promise<GraphSummary[]> {
    const res = await request<{ graphs: GraphSummary[] }>('/api/graphs');
    return res.graphs;
  },

  async createGraph(input: CreateGraphInput): Promise<GraphSnapshot> {
    return request<GraphSnapshot>('/api/graphs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async getGraphBySlug(slug: string): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/by-slug/${encodeURIComponent(slug)}`);
  },

  async getGraphById(graphId: string): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/${encodeURIComponent(graphId)}`);
  },

  async deleteGraph(graphId: string): Promise<void> {
    await request(`/api/graphs/${encodeURIComponent(graphId)}`, {
      method: 'DELETE',
    });
  },

  async importGraph(graphId: string, payload: ImportGraphInput): Promise<GraphSnapshot> {
    return request<GraphSnapshot>(`/api/graphs/${encodeURIComponent(graphId)}/import`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
