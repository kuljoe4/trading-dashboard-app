import React from 'react';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, isOfflineError: false };
    this.handleOnline = this.handleOnline.bind(this);
    this.handleRouteRecovery = this.handleRouteRecovery.bind(this);
  }

  static getDerivedStateFromError(error) {
    const isOfflineError = Boolean(
      error?.isOfflineChunkError ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    );
    return { hasError: true, error, isOfflineError };
  }

  componentDidMount() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('hashchange', this.handleRouteRecovery);
      window.addEventListener('popstate', this.handleRouteRecovery);
    }
  }

  componentWillUnmount() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('hashchange', this.handleRouteRecovery);
      window.removeEventListener('popstate', this.handleRouteRecovery);
    }
  }

  handleOnline() {
    if (this.state.hasError && this.state.isOfflineError) {
      this.setState({ hasError: false, error: null, isOfflineError: false });
    }
  }

  handleRouteRecovery() {
    if (this.state.hasError && this.state.isOfflineError) {
      this.setState({ hasError: false, error: null, isOfflineError: false });
    }
  }

  componentDidCatch(error, errorInfo) {
    console.error("Dashboard Error Boundary caught an error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      const isChunkError = this.state.error?.name === 'ChunkLoadError' ||
                          /failed to fetch dynamically imported module/i.test(this.state.error?.message) ||
                          /error loading dynamically imported module/i.test(this.state.error?.message);
      const isOfflineError = Boolean(
        this.state.isOfflineError ||
        this.state.error?.isOfflineChunkError ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      );

      return (
        <div className="min-h-screen bg-slate-900 flex items-center justify-center p-6 text-center">
          <div className={`max-w-md w-full bg-slate-800 border ${isOfflineError ? 'border-amber-500/35' : 'border-red-500/30'} rounded-xl p-8 shadow-2xl`}>
            <div className={`w-16 h-16 ${isOfflineError ? 'bg-amber-500/10' : 'bg-red-500/10'} rounded-full flex items-center justify-center mx-auto mb-6`}>
              <svg className={`w-8 h-8 ${isOfflineError ? 'text-amber-400' : 'text-red-500'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <h1 className="text-2xl font-bold text-white mb-2">
              {isOfflineError
                ? "You're Offline"
                : isChunkError
                  ? 'Update Available'
                  : 'Something went wrong'}
            </h1>
            <p className="text-slate-400 mb-8">
              {isOfflineError
                ? 'This view was not cached before you went offline. Your cached dashboard and saved state are still available — reconnect to load it.'
                : isChunkError
                  ? 'A new version of the dashboard has been deployed. Please reload to sync with the latest updates.'
                  : 'The dashboard encountered an unexpected error. Your active trades are still being managed by the backend engine.'}
            </p>
            <div className="flex flex-col gap-3">
              {isOfflineError && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.location.hash = '#/';
                    }
                    this.setState({ hasError: false, error: null, isOfflineError: false });
                  }}
                  aria-label="Return to Cockpit"
                  className="w-full py-3 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:outline-none cursor-pointer"
                >
                  Back to Cockpit
                </button>
              )}
              <button
                type="button"
                onClick={() => window.location.reload()}
                aria-label="Reload Dashboard"
                className="w-full py-3 px-4 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none cursor-pointer"
              >
                Reload Dashboard
              </button>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, error: null, isOfflineError: false })}
                aria-label="Try to recover dashboard state"
                className="w-full py-3 px-4 bg-slate-700 hover:bg-slate-600 text-slate-200 font-medium rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-none cursor-pointer"
              >
                Try to Recover
              </button>
            </div>
            {this.state.error && (
              <div className="mt-8 pt-6 border-t border-slate-700 text-left">
                <p className="text-xs font-mono text-slate-500 break-all bg-slate-900/50 p-3 rounded">
                  {this.state.error.toString()}
                </p>
              </div>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
