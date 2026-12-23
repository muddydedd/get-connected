'use client'

/**
 * Last-resort error boundary (Phase 04, P04.04). It replaces the root layout
 * when the layout itself fails, so it defines its own <html>/<body> and
 * carries the Crimson Night tokens inline instead of relying on globals.css.
 */
const TOKENS = `
:root{color-scheme:dark}
body{margin:0;background:#101013;color:#ece9e6;font-family:'DM Sans','Nirmala UI','Vrinda',system-ui,sans-serif;font-size:16px;line-height:1.52;letter-spacing:-.28px}
main{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 20px;box-sizing:border-box;text-align:center}
h1{font-family:'Jersey 10','DM Sans',sans-serif;font-weight:400;font-size:61px;line-height:1;margin:0}
p{color:#a9a6ae;line-height:1.7;margin:14px 0 0;max-width:34em}
.btn{display:inline-flex;align-items:center;justify-content:center;height:52px;padding:0 27px;margin-top:26px;border:0;border-radius:6px;background:#a34956;color:#fff;font-family:'IBM Plex Mono',ui-monospace,monospace;font-size:15px;font-weight:500;letter-spacing:-.2px;cursor:pointer}
.btn:focus-visible{outline:2px solid #e5949e;outline-offset:2px}
`

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <html lang="en">
      <body>
        <style dangerouslySetInnerHTML={{ __html: TOKENS }} />
        <main>
          <div>
            <h1>Something went wrong</h1>
            <p>
              getconnected hit an unexpected error before the page could load. Try again to reload
              the app.
            </p>
            <button type="button" className="btn" onClick={() => reset()}>
              Try again
            </button>
          </div>
        </main>
      </body>
    </html>
  )
}
