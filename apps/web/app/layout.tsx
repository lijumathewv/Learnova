import React, { ReactNode } from 'react';
export const metadata = { title: 'LearnPassport', description: 'AI and human tutoring for school students' };
export default function RootLayout({ children }: { children: ReactNode }) { return <html lang="en"><body style={{fontFamily:'system-ui',margin:40}}>{children}</body></html>; }
