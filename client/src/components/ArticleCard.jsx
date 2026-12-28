import { Link } from 'react-router-dom';
import { formatRelative } from '../utils.js';
import { isSafeImageUrl } from '../safeUrl.js';

export function handleImageError(e) {
  e.currentTarget.classList.add('img-broken');
}

export default function ArticleCard({ article, showSummary = true, compact = false }) {
  return (
    <article className={`card${compact ? ' card-compact' : ''}`}>
      <Link to={`/article/${article.slug}`} className="card-link">
        <div className="card-media">
          {isSafeImageUrl(article.image) && (
            <img
              src={article.image}
              alt={article.title}
              loading="lazy"
              onError={handleImageError}
            />
          )}
        </div>
        <div className="card-body">
          <div className="card-topline">
            <span className="badge">{article.category}</span>
          </div>
          <h3 className="card-title">{article.title}</h3>
          {showSummary && !compact && <p className="card-summary">{article.summary}</p>}
          <div className="card-meta">
            <span>{article.author}</span>
            <span className="dot" aria-hidden="true" />
            <time dateTime={article.publishedAt}>{formatRelative(article.publishedAt)}</time>
          </div>
        </div>
      </Link>
    </article>
  );
}

export function CardSkeleton() {
  return (
    <div className="card skeleton-card" aria-hidden="true">
      <div className="skeleton skeleton-media" />
      <div className="card-body">
        <div className="skeleton skeleton-line w-25" />
        <div className="skeleton skeleton-line w-90" />
        <div className="skeleton skeleton-line w-75" />
        <div className="skeleton skeleton-line w-50" />
      </div>
    </div>
  );
}
