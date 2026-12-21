-- Run this once in the Supabase SQL Editor to enable per-user workspace sync.
-- The frontend only stores workspace text, notes and saved snippets here.
-- Uploaded PDFs and images are processed in the browser and are not uploaded.

create table if not exists public.user_workspaces (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  workspace jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_workspaces enable row level security;

create policy "Users can read their own workspace"
  on public.user_workspaces for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Users can insert their own workspace"
  on public.user_workspaces for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "Users can update their own workspace"
  on public.user_workspaces for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
