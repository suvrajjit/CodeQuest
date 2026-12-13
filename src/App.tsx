import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';
import { LogOut, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { isAmplifyConfigured } from './amplifyConfig';
import { apiClient } from './api/client';
import { StudentView } from './components/StudentView';
import { TeacherView } from './components/TeacherView';
import type { MeResponse } from './types';
import './App.css';

function AuthenticatedWorkspace({ signOut }: { signOut?: () => void }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const profile = await apiClient.getMe();
      setMe(profile);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to verify your Cognito group role with the backend.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiClient
      .getMe()
      .then((profile) => {
        if (active) {
          setMe(profile);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'Unable to verify your Cognito group role with the backend.'
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <span className="brand">GatePass</span>
          <span className="brand-sub">Biometric & Geofenced Attendance</span>
        </div>
        <div className="topbar-right">
          {me && (
            <span className={`pill ${me.role === 'teacher' ? 'pill-blue' : 'pill-green'}`}>
              {me.role.toUpperCase()}
            </span>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={signOut}>
            <LogOut size={16} />
            Sign Out
          </button>
        </div>
      </header>

      <main className="main-container">
        {loading && !me && <div className="card">Verifying your Cognito group role...</div>}

        {error && (
          <div className="card">
            <div className="banner banner-error">
              <ShieldAlert size={18} />
              <span>{error}</span>
            </div>
            <button type="button" className="btn btn-secondary" onClick={loadMe}>
              Retry
            </button>
          </div>
        )}

        {me?.role === 'teacher' && <TeacherView me={me} />}
        {me?.role === 'student' && <StudentView me={me} onRefreshMe={loadMe} />}
      </main>
    </div>
  );
}

function LoginDemoHeader() {
  return (
    <div className="login-demo-banner">
      <div className="login-demo-title">GatePass — Hackathon Demo Credentials</div>
      <div className="login-demo-grid">
        <div className="login-demo-row">
          <span className="pill pill-blue">TEACHER</span>
          <div>
            <div>
              <strong>Email:</strong> <code>suvrajitdey.110013@gmail.com</code>
            </div>
            <div>
              <strong>Password:</strong> <code>Suvro1234*</code>
            </div>
          </div>
        </div>
        <div className="login-demo-row">
          <span className="pill pill-green">STUDENT</span>
          <div>
            <div>
              <strong>Email:</strong> <code>suvrajitdey650@gmail.com</code>
            </div>
            <div>
              <strong>Password:</strong> <code>Suvro1234*</code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const authenticatorComponents = {
  Header: LoginDemoHeader,
};

export default function App() {
  if (!isAmplifyConfigured) {
    return (
      <div className="app-shell">
        <main className="main-container">
          <section className="card">
            <h1>GatePass Setup Required</h1>
            <p className="muted">
              <code>amplify_outputs.json</code> was not found yet. Deploy your Amplify Gen 2
              sandbox first, then reload this page:
            </p>
            <pre className="code-block">npx ampx sandbox --once</pre>
          </section>
        </main>
      </div>
    );
  }

  return (
    <Authenticator
      loginMechanisms={['email']}
      signUpAttributes={['name']}
      components={authenticatorComponents}
    >
      {({ signOut }) => <AuthenticatedWorkspace signOut={signOut} />}
    </Authenticator>
  );
}
