import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { takeToken } from './client.ts';

export const mount = (node: ReactNode) => createRoot(document.getElementById('root')!).render(<StrictMode>{node}</StrictMode>);

/** Render with the access token, or explain where to find it. */
export function withToken(render: (token: string) => ReactNode): void {
  const token = takeToken();
  mount(token ? render(token) : (
    <main className="login">
      <h1>需要访问令牌</h1>
      <p>请使用桥接服务启动时在终端显示的完整地址打开本页，令牌在地址的 # 号之后。</p>
    </main>
  ));
}
