export type ResumeTemplate = 'single' | 'double' | 'academic';
export type ResumeEntry = { title: string; subtitle?: string; period?: string; description?: string; bullets?: string[] };
export type ResumeConfig = {
  version: 1;
  template: ResumeTemplate;
  profile: { name: string; email: string; phone: string; location: string; website: string; summary: string; photoUrl?: string };
  education: ResumeEntry[];
  experience: ResumeEntry[];
  projects: ResumeEntry[];
  skills: { name: string; level?: string; items?: string[] }[];
};

export const EMPTY_RESUME: ResumeConfig = {
  version: 1, template: 'single',
  profile: { name: '', email: '', phone: '', location: '', website: '', summary: '' },
  education: [], experience: [], projects: [], skills: [],
};

export function parseResumeConfig(raw: Record<string, unknown> | undefined): ResumeConfig {
  const value = raw ?? {};
  const profile = (value.profile && typeof value.profile === 'object' && !Array.isArray(value.profile) ? value.profile : {}) as Record<string, unknown>;
  const entries = (key: string) => Array.isArray(value[key]) ? (value[key] as ResumeEntry[]).slice(0, 30) : [];
  const skills = Array.isArray(value.skills) ? (value.skills as ResumeConfig['skills']).slice(0, 30) : [];
  const template = value.template === 'double' || value.template === 'academic' ? value.template : 'single';
  return {
    version: 1, template,
    profile: {
      name: String(profile.name ?? ''), email: String(profile.email ?? ''), phone: String(profile.phone ?? ''),
      location: String(profile.location ?? ''), website: String(profile.website ?? ''), summary: String(profile.summary ?? ''),
      ...(profile.photoUrl ? { photoUrl: String(profile.photoUrl) } : {}),
    },
    education: entries('education'), experience: entries('experience'), projects: entries('projects'), skills,
  };
}
