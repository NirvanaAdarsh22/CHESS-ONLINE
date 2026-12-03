export function PlaceholderPage({ route, title, description, onBackToLobby }) {
  return (
    <section className="shell-card" aria-labelledby="shell-page-title">
      <span className="route-tag">{route}</span>
      <h1 id="shell-page-title" className="page-title">
        {title}
      </h1>
      <p className="page-subtitle">{description}</p>
      <div className="shell-actions">
        <button type="button" className="secondary-btn" onClick={onBackToLobby}>
          Back to Lobby
        </button>
      </div>
    </section>
  );
}
