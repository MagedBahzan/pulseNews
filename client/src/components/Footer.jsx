import { Link } from 'react-router-dom';
import { getCategories } from '../api.js';
import { useAsync } from '../hooks.js';

export default function Footer() {
  const { data } = useAsync(() => getCategories(), []);
  const categories = data?.categories || [];

  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <div className="footer-brand">
          <Link to="/" className="brand">
            <span className="brand-name">
              News<span>Pulse</span>
            </span>
          </Link>
          <p>
            Independent journalism and clear-eyed analysis from around the world. Built as a MERN
            stack demo project.
          </p>
        </div>

        <div>
          <h4 className="footer-heading">Sections</h4>
          <ul className="footer-links">
            {categories.slice(0, 4).map((cat) => (
              <li key={cat.name}>
                <Link to={`/category/${encodeURIComponent(cat.name)}`}>{cat.name}</Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h4 className="footer-heading">More</h4>
          <ul className="footer-links">
            {categories.slice(4).map((cat) => (
              <li key={cat.name}>
                <Link to={`/category/${encodeURIComponent(cat.name)}`}>{cat.name}</Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h4 className="footer-heading">About</h4>
          <ul className="footer-links">
            <li>
              <Link to="/">Latest Stories</Link>
            </li>
            <li>
              <Link to="/search?q=analysis">Search</Link>
            </li>
          </ul>
        </div>
      </div>
      <div className="container footer-bottom">
        <span>&copy; {new Date().getFullYear()} NewsPulse. All rights reserved.</span>
        <span>React &middot; Express &middot; MongoDB &middot; Node.js</span>
      </div>
    </footer>
  );
}
