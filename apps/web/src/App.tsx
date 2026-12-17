import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { BankDetailPage } from './pages/BankDetailPage';
import { EditorPage } from './pages/EditorPage';
import { ExamPage } from './pages/ExamPage';
import { ExamReportPage } from './pages/ExamReportPage';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { SingleQuestionPage } from './pages/SingleQuestionPage';
import { StatsPage } from './pages/StatsPage';
import { StudyPage } from './pages/StudyPage';
import { WrongbookPage } from './pages/WrongbookPage';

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
        <Route path="/" element={<HomePage />} />
        <Route path="/banks/:id" element={<BankDetailPage />} />
        <Route path="/banks/:id/editor" element={<EditorPage />} />
        <Route path="/study/:bankId/:mode" element={<StudyPage />} />
        <Route path="/exam/:runId" element={<ExamPage />} />
        <Route path="/exam-report/:runId" element={<ExamReportPage />} />
        <Route path="/wrongbook" element={<WrongbookPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/questions/:id" element={<SingleQuestionPage />} />
        <Route path="*" element={<Placeholder title="页面构建中" />} />
      </Routes>
    </Layout>
  );
}
