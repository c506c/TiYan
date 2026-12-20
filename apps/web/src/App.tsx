import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { BankDetailPage } from './pages/BankDetailPage';
import { ConflictReviewPage } from './pages/ConflictReviewPage';
import { EditorPage } from './pages/EditorPage';
import { ExamPage } from './pages/ExamPage';
import { ExamReportPage } from './pages/ExamReportPage';
import { GeneratePage } from './pages/GeneratePage';
import { HomePage } from './pages/HomePage';
import { ImportPage } from './pages/ImportPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { SingleQuestionPage } from './pages/SingleQuestionPage';
import { StatsPage } from './pages/StatsPage';
import { StudyPage } from './pages/StudyPage';
import { WrongbookPage } from './pages/WrongbookPage';

export function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/banks/:id" element={<BankDetailPage />} />
        <Route path="/banks/:id/editor" element={<EditorPage />} />
        <Route path="/banks/:id/generate" element={<GeneratePage />} />
        <Route path="/banks/:id/review" element={<ConflictReviewPage />} />
        <Route path="/study/:bankId/:mode" element={<StudyPage />} />
        <Route path="/exam/:runId" element={<ExamPage />} />
        <Route path="/exam-report/:runId" element={<ExamReportPage />} />
        <Route path="/wrongbook" element={<WrongbookPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/import" element={<ImportPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/questions/:id" element={<SingleQuestionPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
