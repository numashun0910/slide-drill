-- Number of questions written by each call; the Pro allowance is counted in questions.
alter table public.usage add column if not exists questions integer not null default 0;
