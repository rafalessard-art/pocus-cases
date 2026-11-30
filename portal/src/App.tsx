import { lazy, Suspense, useEffect, useRef } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { Layout, TopNav } from './components/Layout';
import { Spinner } from './components/ui';
import { isAdmin, isReviewer, isStaff, useAuth } from './lib/auth';
import { useView } from './lib/viewMode';
import { configured } from './lib/supabase';
import { Curriculum } from './pages/Curriculum';
import { ExamPlayer, ExamRehearsal } from './pages/ExamPlayer';
import { ExamsList, LearnerHome } from './pages/LearnerHome';
import { Login } from './pages/Login';
import { MfaChallenge } from './pages/Mfa';
import { RehearsalResult, Result } from './pages/Result';
import { ReviewerHome } from './pages/Demo';
// Staff-only screens are split into separate chunks so learners never download them.
const AdminHome = lazy(() => import('./pages/admin/AdminHome').then((m) => ({ default: m.AdminHome })));
const ExamsAdmin = lazy(() => import('./pages/admin/Exams').then((m) => ({ default: m.ExamsAdmin })));
const ExamEditor = lazy(() => import('./pages/admin/Exams').then((m) => ({ default: m.ExamEditor })));
const ImportExam = lazy(() => import('./pages/admin/Import').then((m) => ({ default: m.ImportExam })));
const MediaLibrary = lazy(() => import('./pages/admin/MediaLibrary').then((m) => ({ default: m.MediaLibrary })));
const People = lazy(() => import('./pages/admin/People').then((m) => ({ default: m.People })));
const QuestionBank = lazy(() => import('./pages/admin/Questions').then((m) => ({ default: m.QuestionBank })));
const QuestionEditor = lazy(() => import('./pages/admin/Questions').then((m) => ({ default: m.QuestionEditor })));
const EvaluationWorkspace = lazy(() => import('./pages/faculty/Evaluation').then((m) => ({ default: m.EvaluationWorkspace })));
const FacultyDashboard = lazy(() => import('./pages/faculty/Faculty').then((m) => ({ default: m.FacultyDashboard })));
const ExamResults = lazy(() => import('./pages/faculty/Faculty').then((m) => ({ default: m.ExamResults })));
const AttemptReview = lazy(() => import('./pages/faculty/Faculty').then((m) => ({ default: m.AttemptReview })));
const LearnerView = lazy(() => import('./pages/faculty/Faculty').then((m) => ({ default: m.LearnerView })));
const BlockOverview = lazy(() => import('./pages/faculty/Itar').then((m) => ({ default: m.BlockOverview })));
const ItarWorkspace = lazy(() => import('./pages/faculty/Itar').then((m) => ({ default: m.ItarWorkspace })));
const ItarSetup = lazy(() => import('./pages/admin/ItarSetup').then((m) => ({ default: m.ItarSetup })));
const MyEvidence = lazy(() => import('./pages/MyEvidence').then((m) => ({ default: m.MyEvidence })));
const AccountSecurity = lazy(() => import('./pages/Account').then((m) => ({ default: m.AccountSecurity })));
const MyRequirements = lazy(() => import('./pages/Requirements').then((m) => ({ default: m.Requirements })));
const DemoAccess = lazy(() => import('./pages/admin/DemoAccess').then((m) => ({ default: m.DemoAccess })));

/**
 * Route guard. Reviewers may open the learner, faculty and admin screens (read-only,
 * fictional data — the database decides what they can read); learner screens need a
 * fictional resident chosen first (staff keep their own access). role 'owner' is the real administrator only.
 */
function RequireAuth({ role }: { role?: 'staff' | 'admin' | 'owner' | 'learner' }) {
  const { loading, session, profile, noAccess, mfaChallengeNeeded, mfaEnrollmentNeeded, environmentMismatch } = useAuth();
  const view = useView();
  const loc = useLocation();
  if (loading) return <Spinner />;
  if (environmentMismatch) return <WrongEnvironment />;
  if (session && mfaChallengeNeeded) return <Navigate to="/mfa" replace state={{ from: loc.pathname }} />;
  if (session && mfaEnrollmentNeeded && loc.pathname !== '/account') return <Navigate to="/account" replace />;
  if (!session || !profile || noAccess) return <Navigate to={{ pathname: "/login", hash: loc.hash }} replace state={{ from: loc.pathname }} />;
  const reviewer = isReviewer(profile);
  if (reviewer && (loc.pathname === '/account' || loc.pathname.startsWith('/exams/attempt/'))) return <Navigate to="/" replace />;
  if (role === 'learner' && reviewer && !view.actingLearner) return <Navigate to="/" replace />;
  if (role === 'staff' && !isStaff(profile) && !reviewer) return <Navigate to="/" replace />;
  if (role === 'admin' && !isAdmin(profile) && !reviewer) return <Navigate to="/" replace />;
  if (role === 'owner' && !isAdmin(profile)) return <Navigate to="/" replace />;
  return role ? <Suspense fallback={<Spinner />}><Outlet /></Suspense> : <Outlet />;
}

function Home() {
  const { profile } = useAuth();
  const view = useView();
  if (view.actingLearner) return <LearnerHome />;
  if (isReviewer(profile)) return <ReviewerHome />;
  return isStaff(profile) ? <Navigate to="/faculty" replace /> : <LearnerHome />;
}

/** The WP3 walkthrough became the real exam player in rehearsal mode; keep old links working. */
function WalkthroughRedirect() {
  const { versionId = '' } = useParams();
  return <Navigate to={`/demo/exam/${versionId}`} replace />;
}

/** Review build connected to the wrong database (see lib/environment.ts): sign out and show nothing else. */
function WrongEnvironment() {
  const { signOut } = useAuth();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    void signOut();
  }, [signOut]);
  return (
    <>
      <TopNav />
      <div className="wrap narrow">
        <h1>Portal unavailable</h1>
        <p>This version of the portal is not connected to its own database, so you have been signed out and nothing was shown. Please let the portal owner know.</p>
      </div>
    </>
  );
}

function NotConfigured() {
  return (
    <>
      <TopNav />
      <div className="wrap narrow">
        <h1>Portal not configured</h1>
        <p>
          This build has no Supabase connection settings (<span className="mono">VITE_SUPABASE_URL</span>, <span className="mono">VITE_SUPABASE_ANON_KEY</span>).
          See <span className="mono">docs/exam-platform/DEPLOYMENT.md</span>. The public teaching cases are unaffected: <a href="/">return to the case series</a>.
        </p>
      </div>
    </>
  );
}

export function App() {
  if (!configured) return <NotConfigured />;
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/mfa" element={<MfaChallenge />} />
      <Route element={<RequireAuth />}>
        {/* the exam player is full-screen, without the site nav */}
        <Route path="/exams/attempt/:attemptId" element={<ExamPlayer />} />
        <Route path="/demo/exam/:versionId" element={<ExamRehearsal />} />
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="/account" element={<Suspense fallback={<Spinner />}><AccountSecurity /></Suspense>} />
          <Route path="/demo/result" element={<RehearsalResult />} />
          <Route path="/demo/walkthrough/:versionId" element={<WalkthroughRedirect />} />
          <Route element={<RequireAuth role="learner" />}>
            <Route path="/curriculum" element={<Curriculum />} />
            <Route path="/exams" element={<ExamsList />} />
            <Route path="/exams/result/:attemptId" element={<Result />} />
            <Route path="/evidence" element={<MyEvidence />} />
            <Route path="/requirements" element={<MyRequirements />} />
          </Route>
          <Route element={<RequireAuth role="staff" />}>
            <Route path="/faculty" element={<FacultyDashboard />} />
            <Route path="/faculty/exams/:versionId" element={<ExamResults />} />
            <Route path="/faculty/attempts/:attemptId" element={<AttemptReview />} />
            <Route path="/faculty/learners/:learnerId" element={<LearnerView />} />
            <Route path="/faculty/evaluations/:evalId" element={<EvaluationWorkspace />} />
            <Route path="/faculty/blocks/:cohortId" element={<BlockOverview />} />
            <Route path="/faculty/itar/:cohortId/:learnerId" element={<ItarWorkspace />} />
          </Route>
          <Route element={<RequireAuth role="admin" />}>
            <Route path="/admin" element={<AdminHome />} />
            <Route path="/admin/media" element={<MediaLibrary />} />
            <Route path="/admin/questions" element={<QuestionBank />} />
            <Route path="/admin/questions/:id" element={<QuestionEditor />} />
            <Route path="/admin/exams" element={<ExamsAdmin />} />
            <Route path="/admin/exams/:examId" element={<ExamEditor />} />
            <Route path="/admin/import" element={<ImportExam />} />
            <Route path="/admin/people" element={<People />} />
            <Route path="/admin/itar" element={<ItarSetup />} />
          </Route>
          <Route element={<RequireAuth role="owner" />}>
            <Route path="/admin/demo-access" element={<DemoAccess />} />
          </Route>
          <Route path="*" element={<div className="wrap"><h1>Not found</h1><p><a href="/app/">Portal home</a></p></div>} />
        </Route>
      </Route>
    </Routes>
  );
}
