-- ============================================================================
-- UniTest 2.0 — Production PostgreSQL Schema (Migration 001)
-- Target: NeonDB Serverless PostgreSQL (Compatible with PostgreSQL 15+)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Users
CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  teacher_verified BOOLEAN NOT NULL DEFAULT FALSE,
  share_progress BOOLEAN NOT NULL DEFAULT TRUE,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON users (LOWER(email));

-- 2. Server Authentication Credentials (never exposed to clients)
CREATE TABLE IF NOT EXISTS auth_credentials (
  uid TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  email_normalized TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_credentials_email_norm
  ON auth_credentials (LOWER(email_normalized));

-- 3. Revokable Authentication Sessions
CREATE TABLE IF NOT EXISTS auth_sessions (
  sid TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('server', 'firebase')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  data JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid
  ON auth_sessions (uid);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_active
  ON auth_sessions (uid, expires_at)
  WHERE revoked_at IS NULL;

-- 4. Educator Classrooms
CREATE TABLE IF NOT EXISTS classrooms (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  enrollment_code TEXT NOT NULL,
  subject TEXT NOT NULL,
  student_count INTEGER NOT NULL DEFAULT 0 CHECK (student_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_classrooms_code_upper
  ON classrooms (UPPER(enrollment_code));

CREATE INDEX IF NOT EXISTS idx_classrooms_teacher_created
  ON classrooms (teacher_id, created_at DESC);

-- 5. Student Classroom Enrollments
CREATE TABLE IF NOT EXISTS enrollments (
  classroom_id TEXT NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  share_assessments BOOLEAN NOT NULL DEFAULT TRUE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL,
  PRIMARY KEY (classroom_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_enrollments_student_joined
  ON enrollments (student_id, joined_at DESC);

CREATE INDEX IF NOT EXISTS idx_enrollments_classroom_joined
  ON enrollments (classroom_id, joined_at DESC);

-- 6. Student Diagnostic & Adaptive Assessments
CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  completed_result_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assessments_owner_created
  ON assessments (owner_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_assessments_owner_status
  ON assessments (owner_user_id, lifecycle_status);

-- 7. Assessment Lifecycle Attempts
CREATE TABLE IF NOT EXISTS assessment_attempts (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  result_id TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  data JSONB NOT NULL,
  UNIQUE (owner_user_id, assessment_id)
);

CREATE INDEX IF NOT EXISTS idx_attempts_owner_assessment
  ON assessment_attempts (owner_user_id, assessment_id);

-- 8. Graded Assessment Results (UNIQUE per owner_user_id + assessment_id prevents duplicate grading)
CREATE TABLE IF NOT EXISTS assessment_results (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  assessment_id TEXT NOT NULL,
  shared_with_classroom BOOLEAN NOT NULL DEFAULT FALSE,
  is_preview BOOLEAN NOT NULL DEFAULT FALSE,
  percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL,
  UNIQUE (owner_user_id, assessment_id)
);

CREATE INDEX IF NOT EXISTS idx_results_owner_submitted
  ON assessment_results (owner_user_id, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_results_classroom_shared
  ON assessment_results (owner_user_id, submitted_at DESC)
  WHERE shared_with_classroom = TRUE AND is_preview = FALSE;

-- 9. Student Concept Mastery Profiles
CREATE TABLE IF NOT EXISTS mastery_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  concepts JSONB NOT NULL
);

-- 10. Personalized Revision Plans
CREATE TABLE IF NOT EXISTS revision_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  assessment_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL,
  UNIQUE (user_id, assessment_id)
);

CREATE INDEX IF NOT EXISTS idx_revision_plans_user_created
  ON revision_plans (user_id, created_at DESC);

-- 11. Educator Question Papers
CREATE TABLE IF NOT EXISTS question_papers (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  educator_approved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_question_papers_owner_created
  ON question_papers (owner_user_id, created_at DESC);

-- 12. Private AI Tutor Conversations
CREATE TABLE IF NOT EXISTS tutor_conversations (
  user_id TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  messages JSONB NOT NULL
);

-- 13. Distributed Rate-Limiting Counters (Shared across Cloud Run & Vercel instances)
CREATE TABLE IF NOT EXISTS rate_limit_counters (
  bucket_key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_expires
  ON rate_limit_counters (expires_at);

-- 14. Durable Assessment Evaluation Concurrency Locks
CREATE TABLE IF NOT EXISTS evaluation_locks (
  lock_key TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_evaluation_locks_expires
  ON evaluation_locks (expires_at);

INSERT INTO schema_migrations (version)
VALUES ('001_initial_schema')
ON CONFLICT (version) DO NOTHING;
