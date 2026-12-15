import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/tailwind.css';
import './styles/desktop.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary
      title="FlowChip Studio 界面发生异常"
      description="应用渲染出现意外错误。点击重试可尝试恢复当前工作区，或重启桌面应用。"
    >
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
