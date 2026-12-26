import { useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { getCategories, getTrending } from '../api.js';
import { useAsync } from '../hooks.js';
import { formatViews } from '../utils.js';

export default function Sidebar() {
  const trending = useAsync(() => getTrending(5), []);
  const categories = useAsync(() => getCategories(), []);
  const [email, setEmail] = useState('');
  const [subscribed, setSubscribed] = useState(false);

  const handleSubscribe = (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSubscribed(true);
    setEmail('');
  };

  return (
    <aside className="sidebar">
      <section className="side-block">
        <h2 className="side-title">Trending Now</h2>
        {trending.loading && (
          <div className="side-skeleton">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="skeleton skeleton-line w-90" />
            ))}
          </div>
        )}
        {trending.error && <p className="side-error">Could not load trending stories.</p>}
        {trending.data &&
          (trending.data.articles.length > 0 ? (
            <ol className="trending-list">
              {trending.data.articles.map((article, index) => (
                <li key={article._id} className="trending-item">
                  <span className="trending-rank">{String(index + 1).padStart(2, '0')}</span>
                  <div>
                    <Link to={`/article/${article.slug}`} className="trending-title">
                      {article.title}
                    </Link>
                    <div className="trending-meta">
                      {article.category} · {formatViews(article.views)} views
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="side-empty">No trending stories yet.</p>
          ))}
      </section>

      <section className="side-block">
        <h2 className="side-title">Browse Sections</h2>
        {categories.data && (
          <ul className="category-list">
            {categories.data.categories.map((cat) => (
              <li key={cat.name}>
                <NavLink
                  to={`/category/${encodeURIComponent(cat.name)}`}
                  className={({ isActive }) => (isActive ? 'category-link active' : 'category-link')}
                >
                  <span>{cat.name}</span>
                  <span className="category-count">{cat.count}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="side-block newsletter-card">
        <h2 className="side-title">Morning Briefing</h2>
        <p className="newsletter-text">
          The day&rsquo;s top stories, delivered to your inbox every weekday morning.
        </p>
        {subscribed ? (
          <p className="newsletter-success">You&rsquo;re subscribed. See you in the morning!</p>
        ) : (
          <form className="newsletter-form" onSubmit={handleSubscribe}>
            <input
              type="email"
              required
              placeholder="your@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-label="Email address"
            />
            <button type="submit" className="btn btn-accent">
              Subscribe
            </button>
          </form>
        )}
      </section>
    </aside>
  );
}
