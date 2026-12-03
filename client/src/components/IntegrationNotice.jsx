export function IntegrationNotice({ title = 'Backend Integration Pending', endpoint, details }) {
  return (
    <div className="integration-notice" role="status">
      <div className="integration-notice-head">
        <span className="integration-badge">Frontend Ready</span>
        <strong>{title}</strong>
      </div>
      {endpoint && (
        <p className="integration-endpoint">
          Required contract: <code>{endpoint}</code>
        </p>
      )}
      <p className="integration-details">{details}</p>
    </div>
  );
}
