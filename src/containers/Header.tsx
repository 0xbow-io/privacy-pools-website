'use client';

import Link from 'next/link';
import { styled } from '@mui/material/styles';
import { CustomRpcButton, Disclaimer, Logo, Menu, SignInButton } from '~/components';
import { ChainSelect } from '~/components/ChainSelect';
import { MaintenanceBanner } from '~/components/MaintenanceBanner';
import { V1NoticeBanner } from '~/components/V1NoticeBanner';
import { VersionSwitch } from '~/components/VersionSwitch';
import { useAuthContext } from '~/hooks';
import { MigrationBanner } from '~/migration';
import { ROUTER, zIndex } from '~/utils';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';

export const Header = () => {
  const { hasWallet, hasSession } = useAuthContext();
  // The menu holds logout and the recovery phrase, so a seed-only session needs it too.
  const showMenu = hasWallet || hasSession;

  return (
    <HeaderWrapper>
      <Disclaimer />
      <V1NoticeBanner />
      <MigrationBanner />
      <MaintenanceBanner />

      <StyledHeader>
        <LeftSection>
          <Link href='/'>
            <Logo />
          </Link>
          <VersionSwitch />
        </LeftSection>
        <Actions>
          {/* On phones the menu has it instead. */}
          {V2_MOVE_ENABLED && (
            <MoveLink href={ROUTER.moveToV2.base} data-testid='move-header-link'>
              Migrate to v2
            </MoveLink>
          )}
          <ChainSelect />

          {/*
            Signed out, the custom RPC form gets its own button. It normally
            lives in the account menu, which is not rendered here, so the one
            setting that decides whether signing in works could only be changed
            after signing in. Signed in, the menu item covers it and this is
            hidden, so there is never more than one way in on screen.
          */}
          {!showMenu && <CustomRpcButton />}
          {!showMenu && <SignInButton />}
          {showMenu && <Menu />}
        </Actions>
      </StyledHeader>
    </HeaderWrapper>
  );
};

const HeaderWrapper = styled('div')(({ theme }) => {
  return {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    zIndex: zIndex.HEADER,
    [theme.breakpoints.down('sm')]: {
      position: 'fixed',
      top: 0,
      left: 0,
      // solid background so scrolled content doesn't bleed through the
      // semi-transparent migration banner on iOS Safari
      backgroundColor: theme.palette.background.default,
    },
  };
});

const StyledHeader = styled('header')(({ theme }) => {
  return {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    width: '100%',
    zIndex: zIndex.HEADER,
    height: '6rem',
    padding: '1.5rem 2rem',
    borderBottom: '1px solid',
    borderColor: theme.palette.grey[900],
    backgroundColor: theme.palette.background.default,
    boxShadow: `0px 8px 20px 0px ${theme.palette.grey[200]}`,
  };
});

const MoveLink = styled(Link)(({ theme }) => ({
  color: theme.palette.text.primary,
  fontSize: '1.4rem',
  whiteSpace: 'nowrap',
  textUnderlineOffset: '0.3rem',
  [theme.breakpoints.down('sm')]: {
    display: 'none',
  },
}));

const Actions = styled('div')({
  display: 'flex',
  width: '100%',
  justifyContent: 'end',
  alignItems: 'center',
  gap: '1rem',
});

const LeftSection = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: '2.4rem',
  [theme.breakpoints.down('sm')]: {
    gap: '1rem',
  },
}));
