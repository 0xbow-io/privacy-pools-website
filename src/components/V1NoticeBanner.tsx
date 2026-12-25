'use client';

import { useEffect, useRef } from 'react';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import { alpha, styled } from '@mui/material';
import { V1_NOTICE_TEXT, V1_NOTICE_URL } from '~/utils/v1Notice';
import { V2_APP_URL } from '~/utils/v2Link';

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
        {V1_NOTICE_TEXT}{' '}
        <NoticeLink href={V2_APP_URL} target='_blank' rel='noopener noreferrer'>
          Go to v2
        </NoticeLink>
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
  backgroundColor: alpha(theme.palette.warning.main, 0.12),
  borderBottom: `1px solid ${alpha(theme.palette.warning.main, 0.3)}`,
  padding: '1.2rem 2rem',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '1rem',
  color: theme.palette.warning.main,
}));

const Text = styled('p')(({ theme }) => ({
  margin: 0,
  fontSize: '1.4rem',
  lineHeight: 1.4,
  color: theme.palette.text.primary,
}));

const NoticeLink = styled('a')(({ theme }) => ({
  marginLeft: '0.4rem',
  color: theme.palette.text.primary,
  fontWeight: 700,
  textDecoration: 'underline',
  textUnderlineOffset: '0.3rem',
  whiteSpace: 'nowrap',
}));
