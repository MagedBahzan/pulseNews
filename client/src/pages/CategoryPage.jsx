import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { getArticles } from '../api.js';
import { useAsync } from '../hooks.js';
import ArticleGrid from '../components/ArticleGrid.jsx';
import Sidebar from '../components/Sidebar.jsx';

export default function CategoryPage() {
  const { name } = useParams();
  const category = decodeURIComponent(name);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState('latest');
  const [reload, setReload] = useState(0);
  const gridRef = useRef(null);

  useEffect(() => {
    setPage(1);
  }, [category, sort]);

  useEffect(() => {
    document.title = `${category} — NewsPulse`;
  }, [category]);

  const list = useAsync(
    () => getArticles({ category, page, limit: 8, sort }),
    [category, page, sort, reload]
  );

  const handlePage = (next) => {
    setPage(next);
    gridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="page">
      <header className="container page-head">
        <div>
          <span className="eyebrow">Section</span>
          <h1 className="page-title">{category}</h1>
          <p className="page-subtitle">
            {list.loading
              ? 'Loading stories...'
              : `${list.data?.total ?? 0} ${list.data?.total === 1 ? 'story' : 'stories'} in this section`}
          </p>
        </div>
        <label className="sort-control">
          <span>Sort by</span>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort articles">
            <option value="latest">Latest</option>
            <option value="popular">Most read</option>
            <option value="oldest">Oldest</option>
          </select>
        </label>
      </header>

      <section className="container layout">
        <div className="main-col" ref={gridRef}>
          <ArticleGrid
            articles={list.data?.articles || []}
            loading={list.loading}
            error={list.error}
            page={list.data?.page || page}
            pages={list.data?.pages || 1}
            onPageChange={handlePage}
            onRetry={() => setReload((r) => r + 1)}
            emptyTitle={`No stories in ${category} yet`}
            emptyText="Check back soon or explore another section."
          />
        </div>
        <Sidebar />
      </section>
    </div>
  );
}
