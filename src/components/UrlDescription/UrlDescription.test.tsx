import React from 'react';
import { render, screen } from '@testing-library/react';
import { UrlDescription } from './UrlDescription';

const warning = /travel without encryption/;

it.each(['http://192.168.1.50:11434', ' HTTP://proxy/v1'])('warns about %p', (url) => {
  render(<UrlDescription url={url}>Required</UrlDescription>);
  expect(screen.getByText('Required')).toBeInTheDocument();
  expect(screen.getByText(warning)).toBeInTheDocument();
});

it.each([undefined, '', 'https://proxy/v1', 'https://proxy/http://x'])('does not warn about %p', (url) => {
  render(<UrlDescription url={url}>Required</UrlDescription>);
  expect(screen.getByText('Required')).toBeInTheDocument();
  expect(screen.queryByText(warning)).toBeNull();
});
