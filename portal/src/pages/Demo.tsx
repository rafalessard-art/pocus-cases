import { Link, useNavigate } from 'react-router-dom';
import { Page } from '../components/Layout';
import { usePerspectives, type FixtureLearner } from '../components/Perspective';
import { Badge, ErrorNote, Spinner, useLoad } from '../components/ui';
import { useAuth } from '../lib/auth';
import { rpc } from '../lib/supabase';
import { setView } from '../lib/viewMode';

/** Landing page for demonstration reviewers (and the owner's reviewer preview). */
export function ReviewerHome() {
  const { access, profile } = useAuth();
  const { preview } = usePerspectives();
  const nav = useNavigate();
  const learners = useLoad(() => rpc<FixtureLearner[]>('demo_fixture_learners'), []);
  const exams = useLoad(() => rpc<RehearsalExam[]>('rehearsal_exams'), []);
  const name = access?.demo?.display_name ?? profile?.full_name ?? '';

  return (
    <Page kicker="Demonstration access" title={`Welcome${name ? `, ${name}` : ''}`}
      subtitle={<>A read-only demonstration of the POCUS rotation portal: its curriculum, learning cases and examinations, with <b>fictional residents</b> and their records. Nothing here is a learner record.</>}>
      <div className="notice" style={{ marginBottom: 20 }} data-testid="reviewer-intro">
        Choose a perspective. Perspectives change what you see, not what you can do: everything is read-only, and the only thing you
        can send is feedback (the <b>Feedback</b> button, top right, on any page).
        {access?.demo?.expires_at && !preview ? ` Your access ends ${new Date(access.demo.expires_at).toLocaleDateString('en-CA')}.` : ''}
      </div>
      <div className="grid">
        <div className="card">
          <h3>Resident</h3>
          <p className="muted small">What a resident sees: requirements, scan logbook, learning-case evidence, examinations and results.</p>
          {learners.loading ? <Spinner /> : learners.error ? <ErrorNote error={learners.error} /> : (
            <ul className="choice-list" data-testid="resident-choices">
              {(learners.data ?? []).map((l) => (
                <li key={l.id}>
                  <button className="btn ghost small" onClick={() => { setView({ perspective: 'resident', actingLearner: { id: l.id, name: l.full_name } }); nav('/'); }}>
                    {l.full_name}
                  </button>{' '}
                  <span className="small muted">{l.training_level ?? ''}{l.blocks[0] ? ` · ${l.blocks[0].name.replace(/ — fictional residents$/, '')}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card">
          <h3>Faculty</h3>
          <p className="muted small">Block overviews, evidence review, scan attestation, EPA verification and ITER drafting for fictional blocks.</p>
          <button className="btn" onClick={() => { setView({ perspective: 'faculty', actingLearner: null }); nav('/faculty'); }} data-testid="open-faculty">Open the Faculty view</button>
        </div>
        <div className="card">
          <h3>Admin</h3>
          <p className="muted small">Examination set-up, the question bank, media library, people and rotation settings (demonstration content only).</p>
          <button className="btn" onClick={() => { setView({ perspective: 'admin', actingLearner: null }); nav('/admin'); }} data-testid="open-admin">Open the Admin view</button>
        </div>
      </div>
      <div className="card flat" style={{ marginTop: 20 }}>
        <h3>Sit an examination</h3>
        <p className="muted small">
          Take an examination in the real exam player, as a resident would — timer, question navigator, flags and the review screen — then see
          the result with every answer and explanation. <b>Nothing is recorded</b>: no attempt is created and no result changes.
        </p>
        {exams.loading ? <Spinner /> : exams.error ? <ErrorNote error={exams.error} /> : (exams.data ?? []).length ? (
          <ul className="choice-list" data-testid="rehearsal-exams">
            {(exams.data ?? []).map((e, i) => (
              <li key={e.exam_version_id}>
                <Link className="btn secondary small" to={`/demo/exam/${e.exam_version_id}`} data-testid={i === 0 ? 'open-walkthrough' : undefined}>
                  {e.title}
                </Link>{' '}
                <span className="small muted">
                  {e.n_items} question{e.n_items === 1 ? '' : 's'}{e.time_limit_minutes ? ` · ${e.time_limit_minutes} min` : ''}
                  {e.status === 'draft' ? <> · <Badge tone="warn">Draft</Badge></> : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="small muted">No examination is available.</p>}
      </div>
      <p className="small muted" style={{ marginTop: 20 }}>
        Settings shown in the portal (pass marks, scan targets, number of attempts, requirement wording) are <b>Draft placeholders</b> pending
        program decisions — they are not program policy. Elentra remains the EPA system of record and One45 the ITER submission platform.
      </p>
    </Page>
  );
}

type RehearsalExam = {
  exam_version_id: string; exam_id: string; title: string; version: number; status: string;
  time_limit_minutes: number | null; n_items: number;
};
