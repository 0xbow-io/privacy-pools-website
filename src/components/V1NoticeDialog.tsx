'use client';

import { useEffect, useState } from 'react';
import { Button, Checkbox, FormControlLabel, Stack, styled, Typography } from '@mui/material';
import { ModalContainer, ModalScroll, SModal } from '~/components/BaseModal';
import { parseNotice, V1_DIALOG_TEXT, V1_DIALOG_TITLE } from '~/utils/v1Notice';

const SEEN_KEY = 'pp_v1_notice_seen';
/** Another text is another notice, so it shows again. */
const NOTICE = `${V1_DIALOG_TITLE}\n${V1_DIALOG_TEXT}`;

const wasSeen = (): boolean => {
  try {
    return sessionStorage.getItem(SEEN_KEY) === NOTICE;
  } catch {
    return false;
  }
};

/** A notice to agree to once per browser session before v1 can be used. It has no close button on purpose. */
export const V1NoticeDialog = () => {
  const [open, setOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);

  // Only the browser knows whether it was seen.
  useEffect(() => {
    if (V1_DIALOG_TITLE && V1_DIALOG_TEXT) setOpen(!wasSeen());
  }, []);

  const handleContinue = () => {
    try {
      sessionStorage.setItem(SEEN_KEY, NOTICE);
    } catch {
      // Storage is off: it shows again on the next page load.
    }
    setOpen(false);
  };

  return (
    <SModal open={open} data-testid='v1-notice-dialog'>
      <ModalContainer size='medium' role='dialog' aria-modal='true' aria-labelledby='v1-notice-title'>
        <ModalScroll>
          <Stack width='100%' gap='2.4rem' padding='3.2rem'>
            <Typography id='v1-notice-title' component='h2' fontSize='2.4rem' fontWeight={700} lineHeight={1.2}>
              {V1_DIALOG_TITLE}
            </Typography>
            {parseNotice(V1_DIALOG_TEXT).map((paragraph, index) => (
              <Typography key={index} fontSize='1.4rem' lineHeight={1.6} color='text.secondary'>
                {paragraph.map(({ text, url }, part) =>
                  url ? (
                    <NoticeLink key={part} href={url} target='_blank' rel='noopener noreferrer'>
                      {text}
                    </NoticeLink>
                  ) : (
                    text
                  ),
                )}
              </Typography>
            ))}
            <FormControlLabel
              sx={{ margin: 0, gap: '0.8rem' }}
              slotProps={{ typography: { fontSize: '1.4rem' } }}
              label='I understand'
              control={
                <Checkbox
                  sx={{ padding: 0 }}
                  checked={understood}
                  onChange={(event) => setUnderstood(event.target.checked)}
                  data-testid='v1-notice-understood'
                />
              }
            />
            <Button
              fullWidth
              variant='contained'
              disabled={!understood}
              onClick={handleContinue}
              data-testid='v1-notice-continue'
            >
              Continue
            </Button>
          </Stack>
        </ModalScroll>
      </ModalContainer>
    </SModal>
  );
};

const NoticeLink = styled('a')({
  color: 'inherit',
  textDecoration: 'underline',
  textUnderlineOffset: '0.3rem',
});
