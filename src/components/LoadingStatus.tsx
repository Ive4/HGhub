export default function LoadingStatus({ children, media = false }: { children: string; media?: boolean }) {
  return <div role="status" className={`hg-loading-status${media ? " hg-playback-loading" : ""}`}>
    <span className="hg-playback-loading-dots" aria-hidden="true"><span/><span/><span/></span>
    <span>{children}</span>
  </div>;
}
