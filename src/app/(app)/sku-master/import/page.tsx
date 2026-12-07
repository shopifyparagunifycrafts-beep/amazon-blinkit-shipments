import Link from 'next/link';
import { requireAccess } from '@/lib/auth/session';
import { PageHeader } from '@/components/ui';
import { SkuImporter } from './importer';

export default async function SkuImportPage() {
  await requireAccess('sku_master', 'write');
  return (<><PageHeader title="Import / update SKUs" sub={<Link className="text-brand" href="/sku-master">← SKU Master</Link>} /><SkuImporter /></>);
}
