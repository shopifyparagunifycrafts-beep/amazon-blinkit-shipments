import { requireAccess } from '@/lib/auth/session';
import { Card, PageHeader } from '@/components/ui';
import { ProductForm } from '../product-form';

export default async function NewSku() {
  await requireAccess('sku_master', 'write');
  return (<><PageHeader title="New SKU" sub="Identifiers (UPC, ASIN, item code) can be added once the SKU exists" /><Card><ProductForm initial={{}} canWrite /></Card></>);
}
