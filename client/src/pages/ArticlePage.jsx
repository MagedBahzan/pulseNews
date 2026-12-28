import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getArticle } from '../api.js';
import { useAsync } from '../hooks.js';
import ArticleCard, { handleImageError } from '../components/ArticleCard.jsx';
import { ArticleBody, ArticleGallery } from '../articleBody.jsx';
import { isSafeImageUrl } from '../safeUrl.js';
import { formatDate, formatViews, initials, readTime } from '../utils.js';

function ArticleSkeleton() {
  return (
    <div className="container article-container" aria-hidden="true">
      <div className="skeleton skeleton-line w-25" />
      <div className="skeleton skeleton-line w-90 tall" />
      <div className="skeleton skeleton-line w-75 tall" />
      <div className="skeleton skeleton-line w-50" />
      <div className="skeleton article-skeleton-img" />
      <div className="skeleton skeleton-line w-90" />
      <div className="skeleton skeleton-line w-90" />
      <div className="skeleton skeleton-line w-75" />
    </div>
  );
}

export default function ArticlePage() {
  const { slug } = useParams();
  const [reload, setReload] = useState(0);
  const [copied, setCopied] = useState(false);
  const { data, loading, error } = useAsync(() => getArticle(slug), [slug, reload]);

  useEffect(() => {
    setCopied(false);
  }, [slug]);

  useEffect(() => {
    if (data?.article) document.title = `${data.article.title} — NewsPulse`;
  }, [data]);

  const handleCopy = async () => {
    const url = window.location.href;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (loading) return <ArticleSkeleton />;

  if (error) {
    return (
      <div className="container article-container">
        <div className="state-box">
          <h3>{error === 'Article not found' ? 'Article not found' : 'Could not load this article'}</h3>
          <p>{error === 'Article not found' ? 'The story may have been moved or removed.' : error}</p>
          <div className="state-actions">
            {error !== 'Article not found' && (
              <button type="button" className="btn btn-accent" onClick={() => setReload((r) => r + 1)}>
                Try again
              </button>
            )}
            <Link to="/" className="btn btn-ghost">
              Back to home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { article, related } = data;
  const shareUrl = encodeURIComponent(window.location.href);

  return (
    <article className="page article-page">
      <div className="container article-container">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          <span aria-hidden="true">/</span>
          <Link to={`/category/${encodeURIComponent(article.category)}`}>{article.category}</Link>
        </nav>

        <header className="article-header">
          <Link to={`/category/${encodeURIComponent(article.category)}`} className="badge">
            {article.category}
          </Link>
          <h1 className="article-title">{article.title}</h1>
          <p className="article-lead">{article.summary}</p>

          <div className="article-meta">
            <div className="author">
              <span className="author-avatar" aria-hidden="true">
                {initials(article.author)}
              </span>
              <div>
                <div className="author-name">{article.author}</div>
                <div className="article-meta-sub">
                  <time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time>
                  <span className="dot" aria-hidden="true" />
                  <span>{readTime(article.content)} min read</span>
                  <span className="dot" aria-hidden="true" />
                  <span>{formatViews(article.views)} views</span>
                </div>
              </div>
            </div>
          </div>
        </header>

        {isSafeImageUrl(article.image) && (
          <figure className="article-figure">
            <img
              src={article.image}
              alt={article.title}
              className="article-img"
              onError={handleImageError}
            />
          </figure>
        )}

        <div className="article-body">
          <ArticleBody content={article.content} />
        </div>

        <ArticleGallery images={article.gallery} />

        {article.tags?.length > 0 && (
          <div className="article-tags">
            {article.tags.map((tag) => (
              <Link key={tag} to={`/search?q=${encodeURIComponent(tag)}`} className="chip">
                #{tag}
              </Link>
            ))}
          </div>
        )}

        <div className="article-share">
          <span className="share-label">Share this story</span>
          <button type="button" className="btn btn-ghost" onClick={handleCopy}>
            {copied ? 'Link copied!' : 'Copy link'}
          </button>
          <a
            className="btn btn-ghost"
            href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(article.title)}&url=${shareUrl}`}
            target="_blank"
            rel="noreferrer noopener"
          >
            Share on X
          </a>
        </div>
      </div>

      {related?.length > 0 && (
        <section className="container related-section">
          <div className="section-head">
            <h2 className="section-title">More in {article.category}</h2>
            <span className="section-rule" aria-hidden="true" />
          </div>
          <div className="card-grid card-grid-3">
            {related.map((item) => (
              <ArticleCard key={item._id} article={item} showSummary={false} />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
