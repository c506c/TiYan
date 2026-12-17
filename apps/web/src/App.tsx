import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';

function Placeholder({ title }: { title: string }) {
  return (
    <div className="max-w-5xl mx-auto p-6">
      <h1 className="tiyan-heading text-2xl font-bold">{title}</h1>
    </div>
  );
}

export function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Placeholder title="题匣书架" />} />
        <Route path="*" element={<Placeholder title="页面加载中" />} />
      </Routes>
    </Layout>
  );
}
