import React from 'react';

export default function HomePage() {
  return (
    <main className="min-h-screen bg-[#090D16] text-slate-100 p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <h1 className="text-3xl font-semibold">AegisHR Enterprise Operations</h1>
        <p className="text-slate-400">
          Next.js App Router frontend configured to connect to the FastAPI backend API.
        </p>
      </div>
    </main>
  );
}
