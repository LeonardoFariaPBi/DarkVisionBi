import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Item 57: a render crash in any view would otherwise be a blank screen with
 * the error only in the console. Show the cause and offer recovery. */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Erro nao capturado em render:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app">
          <main className="main">
            <div className="error-box" role="alert">
              <h2>Falha ao exibir a aplicacao</h2>
              <p>{this.state.error.message}</p>
              <p className="muted" style={{ fontSize: 13 }}>
                O erro esta registrado no console do navegador. Recarregue a pagina
                para tentar novamente; se o problema persistir, os dados do projeto
                permanecem salvos no armazenamento local.
              </p>
              <button className="btn" onClick={() => window.location.reload()}>
                Recarregar pagina
              </button>
            </div>
          </main>
        </div>
      );
    }
    return this.props.children;
  }
}