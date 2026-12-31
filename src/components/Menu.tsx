'use client';

import { MouseEvent, useRef, useState } from 'react';
import {
  ArrowRight,
  Checkmark,
  Copy,
  Download,
  Globe,
  Logout,
  Menu as MenuIcon,
  Wallet,
  Warning,
} from '@carbon/icons-react';
import {
  ListItemIcon,
  Menu as MuiMenu,
  MenuItem,
  Stack,
  styled,
  Typography,
  IconButton,
  useTheme,
} from '@mui/material';
import { captureException } from '@sentry/nextjs';
import { formatUnits } from 'viem';
import { useSignTypedData, useAccount } from 'wagmi';
import { getCustomRpcUrl } from '~/config';
import {
  useGoTo,
  useChainContext,
  useAuthContext,
  useAccountContext,
  useModal,
  useAccountType,
  useNotifications,
  canUseWalletSeedSigning,
} from '~/hooks';
import { ModalType } from '~/types';
import {
  SeedSignatureError,
  deriveMnemonicFromWalletSignature,
  buildSeedDerivationTypedData,
  formatDataNumber,
  getUsdBalance,
  ROUTER,
  truncateAddress,
  zIndex,
  useClipboard,
} from '~/utils';
import { V2_MOVE_ENABLED } from '~/utils/v2Move';

export const Menu = () => {
  const { address } = useAccount();

  const {
    price,
    chainId,
    balanceBN: { value, symbol, decimals },
  } = useChainContext();
  const { logout, hasWallet } = useAuthContext();
  const { seed } = useAccountContext();
  const { setModalOpen } = useModal();
  const { copied, copyToClipboard } = useClipboard({ timeout: 1400 });
  const [isDownloading, setIsDownloading] = useState(false);
  const { signTypedDataAsync } = useSignTypedData();
  const { accountType } = useAccountType();
  const { addNotification } = useNotifications();
  const theme = useTheme();

  // Get signup method and version from localStorage
  const signupMethod = typeof window !== 'undefined' ? localStorage.getItem('signupMethod') : null;
  const walletSeedVersion =
    typeof window !== 'undefined' ? (localStorage.getItem('walletSeedVersion') as 'v1' | 'v2' | null) : null;
  // A wallet sign-up re-derives the phrase behind a fresh signature. A seed-only
  // session has no wallet to ask, so it downloads the seed it already holds.
  const canReDeriveFromWallet = signupMethod === 'wallet' && hasWallet;
  // Holding the seed is the whole condition. Requiring `!hasWallet` as well
  // lost the pair: a seed-only sign-up that later connects a wallet matched
  // neither branch, so the menu item vanished while the phrase sat in memory
  // and the user had to disconnect to get their own recovery phrase back.
  const canDownloadFromMemory = signupMethod !== 'wallet' && !!seed;
  const canDownloadSeedphrase = canReDeriveFromWallet || canDownloadFromMemory;

  const ethBalanceBN = value.toString() ?? '0';
  const balance = formatDataNumber(ethBalanceBN, decimals, 2, false, false, false);
  const usdBalance = price ? getUsdBalance(price, formatUnits(value, decimals), decimals) : null;

  const goTo = useGoTo();

  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = Boolean(anchorEl);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Read when the menu is opened rather than during render, so the label is
  // correct after a reset and nothing touches localStorage on the server.
  const [hasCustomRpc, setHasCustomRpc] = useState(false);

  const handleToggle = (event: MouseEvent<HTMLElement>) => {
    if (event) {
      setAnchorEl(event.currentTarget);
      setHasCustomRpc(!!getCustomRpcUrl(chainId));
    }
    if (open) {
      handleClose();
    }
  };

  const handleClose = () => {
    setAnchorEl(null);
    setTimeout(() => {
      buttonRef.current?.blur();
    }, 0);
  };

  const handleLogout = () => {
    logout();
    goTo(ROUTER.home.base);
  };

  const handleCopyAddress = () => {
    if (address) {
      copyToClipboard(address);
    }
  };

  const handleConnectWallet = () => {
    handleClose();
    setModalOpen(ModalType.CONNECT);
  };

  const handleDownloadSeedPhrase = async () => {
    if (!seed || (canReDeriveFromWallet && !address)) return;

    try {
      setIsDownloading(true);
      let mnemonic = canReDeriveFromWallet ? '' : seed;

      if (canReDeriveFromWallet && address) {
        // Same rule as sign-in: only a plain or EIP-7702 EOA may turn a signature into the seed.
        if (!canUseWalletSeedSigning(accountType)) {
          addNotification(
            accountType === null ? 'info' : 'error',
            accountType === null
              ? 'Still checking your wallet type. Please try again in a moment.'
              : 'The connected wallet cannot be used to re-create your seedphrase. Use your downloaded backup seedphrase.',
          );
          handleClose();
          return;
        }
        // Use stored version, or default to v1 for backward compatibility with users who signed in before version tracking
        const version: 'v1' | 'v2' = walletSeedVersion || 'v1';

        const { domain, types, primaryType, message } = buildSeedDerivationTypedData(address, version);
        const signature = await signTypedDataAsync({ domain, types, primaryType, message });

        // Debug: Log signature details (only in development with debug flag)
        if (process.env.NEXT_PUBLIC_SHOW_SEED_DEBUG === 'true') {
          console.log('Download signature debug:');
          console.log('- Wallet address:', address);
          console.log('- Signature length:', signature.length);
          console.log('- Signature:', signature);
        }

        mnemonic = await deriveMnemonicFromWalletSignature(signature, address!, version);
      }

      // Download the seedphrase
      const addressLine = address ? `Wallet Address: ${address}\n\n` : '';
      const content = `Privacy Pools Recovery Phrase\n\n${addressLine}Recovery Phrase:\n${mnemonic}\n\nIMPORTANT: Keep this file secure and never share it with anyone.\nThis phrase is the ONLY way to recover your account if you lose access.`;
      const blob = new Blob([content], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `privacy-pools-recovery-${address ?? 'account'}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      captureException(err, { tags: { stage: 'download_seedphrase' } });
      if (err instanceof SeedSignatureError) {
        addNotification(
          'error',
          'The connected wallet cannot be used to re-create your seedphrase. Use your downloaded backup seedphrase.',
        );
      }
    } finally {
      setIsDownloading(false);
    }

    handleClose();
  };

  return (
    <>
      <SIconButton ref={buttonRef} open={open} onClick={handleToggle} data-testid='account-menu-button'>
        <MenuIcon size={16} />
      </SIconButton>
      <SMenu
        anchorEl={anchorEl}
        id='account-menu'
        open={open}
        onClose={handleClose}
        transformOrigin={{ horizontal: 'left', vertical: 0 }}
        anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
        elevation={0}
      >
        {hasWallet && (
          <Stack direction='column' alignItems='start'>
            <EthText variant='h6'>
              {balance}
              <span>{symbol}</span>
            </EthText>
            {usdBalance && <BalanceUsd variant='body2'>{`~ ${usdBalance}`}</BalanceUsd>}
          </Stack>
        )}

        {address ? (
          <SMenuItem onClick={handleCopyAddress}>
            <ListItemIcon>
              <Wallet size={16} />
            </ListItemIcon>
            {truncateAddress(address)}

            {copied ? (
              <Checkmark size={16} color={theme.palette.text.disabled} />
            ) : (
              <Copy size={16} color={theme.palette.text.disabled} />
            )}
          </SMenuItem>
        ) : (
          <SMenuItem onClick={handleConnectWallet} data-testid='menu-connect-wallet'>
            <ListItemIcon>
              <Wallet size={16} />
            </ListItemIcon>
            Connect Wallet
          </SMenuItem>
        )}

        {V2_MOVE_ENABLED && (
          <SMenuItem
            sx={{ display: { sm: 'none' } }}
            onClick={() => {
              handleClose();
              goTo(ROUTER.moveToV2.base);
            }}
            data-testid='move-menu-item'
          >
            <ListItemIcon>
              <ArrowRight size={16} />
            </ListItemIcon>
            Migrate to v2
          </SMenuItem>
        )}

        {seed && canDownloadSeedphrase && (
          <SMenuItem onClick={handleDownloadSeedPhrase} disabled={isDownloading}>
            <ListItemIcon>
              <Download size={16} />
            </ListItemIcon>
            {isDownloading ? 'Authenticating...' : 'Download Recovery Phrase'}
          </SMenuItem>
        )}

        {hasWallet && (
          <SMenuItem
            onClick={() => {
              handleClose();
              setModalOpen(ModalType.SELF_REPORT);
            }}
          >
            <ListItemIcon>
              <Warning size={16} />
            </ListItemIcon>
            Report Compromised Address
          </SMenuItem>
        )}

        <SMenuItem onClick={handleLogout}>
          <ListItemIcon>
            <Logout size={16} />
          </ListItemIcon>
          Logout
        </SMenuItem>

        <SMenuItem
          data-testid='custom-rpc-menu-item'
          onClick={() => {
            handleClose();
            setModalOpen(ModalType.CUSTOM_RPC);
          }}
        >
          <ListItemIcon>
            <Globe size={16} />
          </ListItemIcon>
          {hasCustomRpc ? 'Using custom RPC' : 'Use custom RPC'}
        </SMenuItem>
      </SMenu>
    </>
  );
};

const SIconButton = styled(IconButton, {
  shouldForwardProp: (prop) => prop !== 'open',
})<{ open: boolean }>(({ theme, open }) => {
  return {
    color: theme.palette.text.primary,
    ...(open && {
      border: theme.palette.border.main,
      color: theme.palette.primary.contrastText,
      backgroundColor: theme.palette.text.primary,
    }),
  };
});

const SMenu = styled(MuiMenu)(({ theme }) => {
  return {
    zIndex: zIndex.HEADER + 1,
    marginTop: '1.5rem',
    '.MuiList-root.MuiList-padding.MuiMenu-list': {
      marginTop: '0rem',
    },
    '& .MuiListItemIcon-root': {
      color: theme.palette.text.primary,
    },
    '& .MuiList-root': {
      borderRadius: '0',
      padding: '0.8rem 2.4rem',
      minWidth: '30rem',
      border: '1px solid',
      borderColor: theme.palette.grey[900],
    },
    '& .MuiButtonBase-root:hover': {
      background: 'unset',
    },
    '& .Mui-disabled': {
      opacity: '1',
    },
  };
});

const SMenuItem = styled(MenuItem)(() => ({
  padding: '1.6rem 0',
  fontSize: '1.6rem',
  fontWeight: 400,
  lineHeight: 'normal',

  '& svg:not(:first-child)': {
    marginLeft: 'auto',
  },
}));

const EthText = styled(Typography)({
  fontWeight: 300,
  fontSize: '2.4rem',
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  span: {
    fontSize: '1.6rem',
    marginLeft: '0.4rem',
  },
});

const BalanceUsd = styled(Typography)({
  fontWeight: 300,
  fontSize: '1.2rem',
});
