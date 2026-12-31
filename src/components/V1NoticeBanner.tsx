'use client';

import { useEffect, useRef } from 'react';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import { styled } from '@mui/material';
import { parseNotice, V1_NOTICE_TEXT, V1_NOTICE_URL } from '~/utils/v1Notice';

const HEIGHT_VAR = '--v1-notice-height';

/** Header notice about v1. It has no dismiss button on purpose: everyone with funds here should see it. */
export const V1NoticeBanner = () => {
  const bannerRef = useRef<HTMLDivElement>(null);

  // The header is fixed on phones, so the page content is pushed down by this height.
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return;
    const observer = new ResizeObserver(() => {
      document.body.style.setProperty(HEIGHT_VAR, `${banner.offsetHeight}px`);
    });
    observer.observe(banner);
    return () => {
      observer.disconnect();
      document.body.style.removeProperty(HEIGHT_VAR);
    };
  }, []);

  if (!V1_NOTICE_TEXT) return null;

  return (
    <Root ref={bannerRef} role='status' data-testid='v1-notice'>
      <WarningAmberRoundedIcon fontSize='small' />
      <Text>
        {parseNotice(V1_NOTICE_TEXT)
          .flat()
          .map(({ text, url }, part) =>
            url ? (
              <InlineLink key={part} href={url} target='_blank' rel='noopener noreferrer'>
                {text}
              </InlineLink>
            ) : (
              text
            ),
          )}
        {V1_NOTICE_URL && (
          <>
            {' '}
            <NoticeLink href={V1_NOTICE_URL} target='_blank' rel='noopener noreferrer'>
              Learn more
            </NoticeLink>
          </>
        )}
      </Text>
    </Root>
  );
};

const Root = styled('div')(({ theme }) => ({
  width: '100%',
  // The red of the theme is a muted one.
  backgroundColor: '#c62828',
  padding: '1.2rem 2rem',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '1rem',
  color: theme.palette.common.white,
}));

const Text = styled('p')(() => ({
  margin: 0,
  fontSize: '1.4rem',
  lineHeight: 1.4,
  color: 'inherit',
}));

const InlineLink = styled('a')(() => ({
  color: 'inherit',
  fontWeight: 700,
  textDecoration: 'underline',
  textUnderlineOffset: '0.3rem',
}));

const NoticeLink = styled(InlineLink)(() => ({
  marginLeft: '0.4rem',
  whiteSpace: 'nowrap',
}));
