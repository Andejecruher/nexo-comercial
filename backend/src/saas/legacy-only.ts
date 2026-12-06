// Import before any legacy providers, polling loops or connection setup.
if (process.env.NEXO_RUNTIME_PROFILE === 'saas') {
  throw new Error('Legacy communications are disabled in the SaaS runtime profile');
}

export {};
