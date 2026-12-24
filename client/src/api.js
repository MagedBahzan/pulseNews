async function request(path) {
  const res = await fetch(`/api${path}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error = new Error(body.message || `Request failed (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === 'All') return;
    search.set(key, value);
  });
  const query = search.toString();
  return query ? `?${query}` : '';
}

export const getArticles = (params) => request(`/articles${buildQuery(params)}`);
export const getFeatured = (limit = 4) => request(`/articles/featured?limit=${limit}`);
export const getTrending = (limit = 5) => request(`/articles/trending?limit=${limit}`);
export const getArticle = (slug) => request(`/articles/${encodeURIComponent(slug)}`);
export const getCategories = () => request('/categories');
