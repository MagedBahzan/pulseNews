import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getArticles } from '../api.js';
import { useAsync } from '../hooks.js';
import ArticleGrid from '../components/ArticleGrid.jsx';
import Sidebar from '../components/Sidebar.jsx';

const SUGGESTIONS = ['AI', 'climate', 'markets', 'elections', 'space', 'health', 'football', 'film'];

export default function SearchPage() {
  const [searchParams] = useSearchParams();
  const q = (searchParams.get('q') || '').trim();
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState('latest');
  const [reload, setReload] = useState(0);
  const gridRef = useRef(null);

  useEffect(() => {
    setPage(1);
  }, [q, sort]);

  useEffect(() => {
    document.title = q ? `Search: ${q} — NewsPulse` : 'Search — NewsPulse';
  }, [q]);

  const results = useAsync(
    () =>
      q
        ? getArticles({ q, page, limit: 8, sort })
        : Promise.resolve({ articles: [], total: 0, page: 1, pages: 0 }),
    [q, page, sort, reload]
  );

  const handlePage = (next) => {
    setPage(next);
    gridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="page">
      <header className="container page-head">
        <div>
          <span className="eyebrow">Search</span>
          {q ? (
            <>
              <h1 className="page-title">
                Results for &ldquo;{q}&rdquo;
              </h1>
              <p className="page-subtitle">
                {results.loading
                  ? 'Searching...'
                  : `${results.data?.total ?? 0} ${results.data?.total === 1 ? 'article' : 'articles'} found`}
              </p>
            </>
          ) : (
            <>
              <h1 className="page-title">Search NewsPulse</h1>
              <p className="page-subtitle">Use the search box above to find stories by keyword, topic, or author.</p>
            </>
          )}
        </div>
        {q && (
          <label className="sort-control">
            <span>Sort by</span>
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort results">
              <option value="latest">Latest</option>
              <option value="popular">Most read</option>
              <option value="oldest">Oldest</option>
            </select>
          </label>
        )}
      </header>

      <section className="container layout">
        <div className="main-col" ref={gridRef}>
          {q ? (
            <ArticleGrid
              articles={results.data?.articles || []}
              loading={results.loading}
              error={results.error}
              page={results.data?.page || page}
              pages={results.data?.pages || 1}
              onPageChange={handlePage}
              onRetry={() => setReload((r) => r + 1)}
              emptyTitle={`No results for “${q}”`}
              emptyText="Check your spelling or try a broader keyword."
            />
          ) : (
            <div className="state-box state-box-left">
              <h3>Popular topics</h3>
              <div className="chip-row">
                {SUGGESTIONS.map((tag) => (
                  <Link key={tag} to={`/search?q=${encodeURIComponent(tag)}`} className="chip">
                    {tag}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
        <Sidebar />
      </section>
    </div>
  );
}
