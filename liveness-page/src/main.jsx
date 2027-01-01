import React from 'react'
import { createRoot } from 'react-dom/client'
import { ThemeProvider } from '@aws-amplify/ui-react'
import { FaceLivenessDetectorCore } from '@aws-amplify/ui-react-liveness'
import '@aws-amplify/ui-react/styles.css'
import '@aws-amplify/ui-react-liveness/styles.css'
import './page.css'

/**
 * The AWS Face Liveness check, shown inside the Okyra mobile app's WebView.
 * The app injects window.__LIVENESS__ = { sessionId, region, credentials } before this page loads (the backend created the
 * session and short-lived, liveness-only credentials) and listens for the messages posted back: complete, cancel, error.
 * The page never decides whether the person is live: the backend reads the result from AWS afterwards.
 */
const tell = (message) => window.ReactNativeWebView?.postMessage(JSON.stringify(message))
const setup = window.__LIVENESS__

function Page() {
  if (!setup?.sessionId || !setup?.credentials) {
    return <p className="note">Open this check from the Okyra app.</p>
  }
  const { accessKeyId, secretAccessKey, sessionToken, expiration } = setup.credentials
  return (
    <ThemeProvider>
      <div className="holder">
        <FaceLivenessDetectorCore
          sessionId={setup.sessionId}
          region={setup.region}
          config={{
            credentialProvider: async () => ({ accessKeyId, secretAccessKey, sessionToken, expiration: new Date(expiration) }),
          }}
          onAnalysisComplete={async () => tell({ type: 'complete' })}
          onUserCancel={() => tell({ type: 'cancel' })}
          onError={(e) => tell({ type: 'error', message: e?.error?.message || e?.state || 'The face check failed' })}
        />
      </div>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')).render(<Page />)
