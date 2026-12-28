import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getArticles, getFeatured } from '../api.js';
import { useAsync } from '../hooks.js';
import ArticleGrid from '../components/ArticleGrid.jsx';
import Sidebar from '../components/Sidebar.jsx';
import { handleImageError } from '../components/ArticleCard.jsx';
import { isSafeImageUrl } from '../safeUrl.js';
import { formatRelative, readTime } from '../utils.js';

function HeroMain({ article }) {
  return (
    <article className="hero-main">
      {isSafeImageUrl(article.image) && (
        <img className="hero-img" src={article.image} alt={article.title} onError={handleImageError} />
      )}
      <div className="hero-overlay" />
      <div className="hero-content">
        <Link to={`/category/${encodeURIComponent(article.category)}`} className="badge badge-onimage">
          {article.category}
        </Link>
        <h1 className="hero-title">
          <Link to={`/article/${article.slug}`}>{article.title}</Link>
        </h1>
        <p className="hero-summary">{article.summary}</p>
        <div className="hero-meta">
          <span>{article.author}</span>
          <span className="dot" aria-hidden="true" />
          <time dateTime={article.publishedAt}>{formatRelative(article.publishedAt)}</time>
        </div>
      </div>
    </article>
  );
}

function HeroSide({ article }) {
  return (
    <article className="hero-side-card">
      {isSafeImageUrl(article.image) && (
        <img
          className="hero-img"
          src={article.image}
          alt={article.title}
          loading="lazy"
          onError={handleImageError}
        />
      )}
      <div className="hero-overlay" />
      <div className="hero-content">
        <Link to={`/category/${encodeURIComponent(article.category)}`} className="badge badge-onimage">
          {article.category}
        </Link>
        <h2 className="hero-side-title">
          <Link to={`/article/${article.slug}`}>{article.title}</Link>
        </h2>
        <div className="hero-meta">
          <span>{article.author}</span>
          <span className="dot" aria-hidden="true" />
          <time dateTime={article.publishedAt}>{formatRelative(article.publishedAt)}</time>
        </div>
      </div>
    </article>
  );
}

function HeroSkeleton() {
  return (
    <section className="container hero-section" aria-hidden="true">
      <div className="skeleton hero-skeleton-main" />
      <div className="hero-side">
        <div className="skeleton hero-skeleton-side" />
        <div className="skeleton hero-skeleton-side" />
      </div>
    </section>
  );
}

export default function HomePage() {
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const gridRef = useRef(null);

  const featured = useAsync(() => getFeatured(3), [reload]);
  const latest = useAsync(() => getArticles({ page, limit: 8, sort: 'latest' }), [page, reload]);

  useEffect(() => {
    document.title = 'NewsPulse — Breaking News & Analysis';
  }, []);

  const hero = featured.data?.articles?.[0];
  const secondary = featured.data?.articles?.slice(1, 3) || [];

  const handlePage = (next) => {
    setPage(next);
    gridRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="page">
      {featured.loading ? (
        <HeroSkeleton />
      ) : (
        hero && (
          <section className="container hero-section">
            <HeroMain article={hero} />
            {secondary.length > 0 && (
              <div className="hero-side">
                {secondary.map((article) => (
                  <HeroSide key={article._id} article={article} />
                ))}
              </div>
            )}
          </section>
        )
      )}

      <section className="container layout">
        <div className="main-col" ref={gridRef}>
          <div className="section-head">
            <h2 className="section-title">Latest Stories</h2>
            <span className="section-rule" aria-hidden="true" />
          </div>
          <ArticleGrid
            articles={latest.data?.articles || []}
            loading={latest.loading}
            error={latest.error}
            page={latest.data?.page || page}
            pages={latest.data?.pages || 1}
            onPageChange={handlePage}
            onRetry={() => setReload((r) => r + 1)}
            emptyTitle="No stories published yet"
            emptyText="The newsroom is just getting started — new articles will appear here as soon as they are published."
          />
        </div>
        <Sidebar />
      </section>
    </div>
  );
}
