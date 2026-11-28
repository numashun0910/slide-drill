-- What a usage row was for: writing questions, or reading the exam information before them.
alter table public.usage add column if not exists task text not null default 'questions';
